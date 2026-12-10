mod vnc_proxy;

use base64::Engine;
use cabin_core::{
    BlueprintSpec, CabinManager, CabinStatus, CreateCabinRequest, DoctorReport, ExecOutput,
    GuestHealth, NetSyncReport, SnapshotRecord,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};
use vnc_proxy::VncProxyPool;

#[derive(Debug, Clone, Serialize)]
struct EmbeddedVncSession {
    ws_url: String,
    username: String,
    password: String,
    ip: String,
}

#[derive(Debug, Clone, Serialize)]
struct OverviewPayload {
    doctor: DoctorReport,
    cabins: Vec<CabinStatus>,
    blueprints: Vec<BlueprintSpec>,
}

#[derive(Debug, Clone, Deserialize)]
struct UiCreateRequest {
    name: String,
    blueprint: String,
    base_image: Option<String>,
    cpu: Option<u32>,
    memory_mb: Option<u32>,
    project: Option<String>,
    isolate_audio: bool,
    isolate_clipboard: bool,
}

async fn run_blocking<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务调度失败: {e}"))?
}

fn open_manager() -> Result<CabinManager, String> {
    CabinManager::open().map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_overview() -> Result<OverviewPayload, String> {
    run_blocking(|| {
        let mgr = open_manager()?;
        let doctor = mgr.doctor().map_err(|e| e.to_string())?;
        let cabins = mgr.list().map_err(|e| e.to_string())?;
        let blueprints = mgr.blueprints();
        Ok(OverviewPayload {
            doctor,
            cabins,
            blueprints,
        })
    })
    .await
}

#[tauri::command]
async fn create_cabin(req: UiCreateRequest) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.create(CreateCabinRequest {
            name: req.name,
            blueprint: req.blueprint,
            base_image: req.base_image.filter(|s| !s.trim().is_empty()),
            cpu: req.cpu,
            memory_mb: req.memory_mb,
            ssh_user: None,
            ssh_key: None,
            project: req.project.filter(|s| !s.trim().is_empty()),
            mounts: vec![],
            isolate_audio: req.isolate_audio,
            isolate_clipboard: req.isolate_clipboard,
        })
        .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn start_cabin(name: String, auto_switch: bool) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.start(&name, auto_switch, 90).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn stop_cabin(name: String) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.stop(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn snapshot_cabin(
    name: String,
    tag: String,
    note: Option<String>,
) -> Result<SnapshotRecord, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.snapshot(&name, &tag, note.filter(|s| !s.trim().is_empty()))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn rollback_cabin(name: String, tag: String) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.rollback(&name, &tag).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn delete_cabin(name: String) -> Result<(), String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.delete(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_cabin_desktop(name: String) -> Result<String, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.open_desktop(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_embedded_vnc(
    name: String,
    pool: State<'_, VncProxyPool>,
) -> Result<EmbeddedVncSession, String> {
    let name_clone = name.clone();
    let (ip, username, password) = run_blocking(move || {
        let mgr = open_manager()?;
        mgr.ensure_remote_desktop(&name_clone)
            .map_err(|e| e.to_string())
    })
    .await?;

    let ws_url = pool.ensure_proxy(&name, &ip).await?;
    Ok(EmbeddedVncSession {
        ws_url,
        username,
        password,
        ip,
    })
}

#[tauri::command]
async fn close_embedded_vnc(name: String, pool: State<'_, VncProxyPool>) -> Result<(), String> {
    pool.close_proxy(&name);
    Ok(())
}

#[tauri::command]
async fn open_artifacts_folder(name: String) -> Result<String, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let dir = mgr.paths.cabin_artifacts(&name);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let out = Command::new("open")
            .arg(&dir)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(dir.to_string_lossy().to_string())
    })
    .await
}

fn encode_image_data_url(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mime = match path.extension().and_then(|e| e.to_str()) {
        Some("png") => "image/png",
        _ => "image/jpeg",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[tauri::command]
async fn capture_cabin_thumb(name: String) -> Result<String, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let path = mgr.screen_thumb(&name).map_err(|e| e.to_string())?;
        encode_image_data_url(&path)
    })
    .await
}

#[tauri::command]
async fn read_cached_thumb(name: String) -> Result<Option<String>, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let jpg = mgr.paths.cabin_thumb(&name);
        if jpg.exists() {
            return Ok(Some(encode_image_data_url(&jpg)?));
        }
        let png = mgr.paths.cabin_preview(&name);
        if png.exists() {
            return Ok(Some(encode_image_data_url(&png)?));
        }
        Ok(None)
    })
    .await
}

#[tauri::command]
async fn probe_guest_health(name: String) -> Result<GuestHealth, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.probe_guest(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn sync_cabin_network(name: String) -> Result<NetSyncReport, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.sync_network(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn exec_cabin_command(
    name: String,
    command: String,
    forward_agent: bool,
) -> Result<ExecOutput, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.exec(&name, &command, forward_agent)
            .map_err(|e| e.to_string())
    })
    .await
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "打开 Cabin 总控台", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 Cabin", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Cabin — 独立计算舱总控台")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _ = builder.build(app)?;
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .manage(VncProxyPool::default())
        .setup(|app| {
            let _ = setup_tray(app);
            Ok(())
        })
        .on_window_event(|window, event| {
            // 点击关闭按钮时隐藏到菜单栏常驻，不中断后台隔离舱
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_overview,
            create_cabin,
            start_cabin,
            stop_cabin,
            snapshot_cabin,
            rollback_cabin,
            delete_cabin,
            open_cabin_desktop,
            open_embedded_vnc,
            close_embedded_vnc,
            open_artifacts_folder,
            capture_cabin_thumb,
            read_cached_thumb,
            probe_guest_health,
            sync_cabin_network,
            exec_cabin_command,
        ]);

    if let Err(e) = builder.run(tauri::generate_context!()) {
        eprintln!("Cabin desktop exited with error: {e}");
    }
}
