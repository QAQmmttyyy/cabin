mod cli_delivery;
mod preparation;
mod release;
mod vnc_proxy;

use base64::Engine;
use cabin_core::{
    bootstrap_host_env as core_bootstrap_host_env, configure_mcp_client as core_configure_mcp_client,
    detect_mcp_clients as core_detect_mcp_clients,
    detect_skill_targets as core_detect_skill_targets, embedded_skill_markdown,
    install_cabin_skill as core_install_cabin_skill, resolve_cabin_bin,
    BlueprintSpec, BootstrapReport, CabinEvent, CabinManager, CabinStatus, CreateCabinRequest,
    DoctorReport, GuestHealth, McpClientStatus, McpProbeResult, NetworkState, PreStartAssessment,
    SkillTargetStatus, SnapshotRecord, StartProxyGuardOptions,
};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use vnc_proxy::VncProxyPool;

const TRAY_TEMPLATE_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

#[derive(Debug, Clone, Serialize, Default)]
struct StateChangePayload {
    /// 触发来源：registry / events / runtime
    reason: String,
    latest_event: Option<CabinEvent>,
    preview_events: Vec<CabinEvent>,
    // Last screenshot outcome per cabin, independent of unrelated later events.
    failed_previews: std::collections::HashSet<String>,
}

#[derive(Serialize)]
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
    cabin_bin: String,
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
        let mgr = CabinManager::open_for_inspection().map_err(|e| e.to_string())?;
        let (doctor, cabins) = mgr.desktop_report().map_err(|e| e.to_string())?;
        let blueprints = mgr.blueprints();
        let cabin_bin = resolve_cabin_bin();
        Ok(OverviewPayload {
            doctor,
            cabins,
            blueprints,
            cabin_bin,
        })
    })
    .await
}

#[tauri::command]
async fn create_cabin(req: UiCreateRequest) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let name = req.name.clone();
        let res = mgr.create(CreateCabinRequest {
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
        });
        mgr.record_activity(
            "desktop",
            "create",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) => format!("新建计算舱 {name}"),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn check_start_proxy_risk(name: String) -> Result<PreStartAssessment, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.assess_start_proxy_risk(&name)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_desktop_mode(name: String, instance: String, mode: cabin_core::LaunchMode) -> Result<(), String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let result = mgr.save_desktop_mode(&name, &instance, mode);
        mgr.record_activity("desktop", "save_desktop_mode", Some(&name), result.is_ok(), 0,
            if result.is_ok() { "已保存下次启动设置" } else { "未能保存启动设置" });
        result.map_err(|e| e.to_string())
    }).await
}

#[tauri::command]
async fn start_cabin(
    name: String,
    switch_from: Option<cabin_core::manager::SwitchFrom>,
    allow_proxy_risk: Option<bool>,
    mode: cabin_core::LaunchMode,
    instance: String,
    restart_pid: Option<i32>,
) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let allow_risk = allow_proxy_risk.unwrap_or(false);
        let guard = if allow_risk {
            StartProxyGuardOptions {
                allow_risky_start: true,
            }
        } else {
            StartProxyGuardOptions::from_env()
        };
        let res = mgr.launch_desktop(&name, &instance, mode, restart_pid, switch_from, guard);
        mgr.record_activity(
            "desktop",
            if restart_pid.is_some() { "restart" } else { "start" },
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) if allow_risk => "已确认继续启动，计算舱已就绪".into(),
                Ok(_) => "启动并就绪".into(),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| match e {
            cabin_core::CabinError::HostProxyInterrupted(_) =>
                "未能确认这台 Mac 的原代理连接。请查看计算舱状态，连接恢复后再继续操作。".into(),
            _ => e.to_string(),
        })
    })
    .await
}

#[tauri::command]
async fn stop_cabin(name: String, instance: String, running_pid: Option<i32>) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.stop_checked(&name, Some((&instance, running_pid)));
        mgr.record_activity(
            "desktop",
            "stop",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) => "已停止计算舱".into(),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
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
        let t0 = Instant::now();
        let res = mgr.snapshot(&name, &tag, note.filter(|s| !s.trim().is_empty()));
        mgr.record_activity(
            "desktop",
            "snapshot",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) => format!("创建快照 {tag}"),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn rollback_cabin(name: String, tag: String) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.rollback(&name, &tag);
        mgr.record_activity(
            "desktop",
            "rollback",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) => format!("回滚至快照 {tag}"),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn delete_cabin(name: String) -> Result<(), String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.delete(&name);
        mgr.record_activity(
            "desktop",
            "delete",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) => format!("删除计算舱 {name}"),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn focus_native_window(name: String, instance: String, running_pid: i32) -> Result<(), String> {
    run_blocking(move || open_manager()?.focus_checked(&name, Some((&instance, running_pid))).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn open_cabin_desktop(name: String) -> Result<String, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.open_desktop(&name);
        mgr.record_activity(
            "desktop",
            "open_desktop",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(url) => format!("拉起系统屏幕共享 ({url})"),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn verify_login(name: String, instance: String, running_pid: Option<i32>) -> Result<String, String> {
    run_blocking(move || open_manager()?.verify_login(&name, Some((&instance, running_pid))).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn login_public_key(name: String, instance: String) -> Result<String, String> {
    run_blocking(move || open_manager()?.login_public_key(&name, &instance).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn read_screen_password(name: String, instance: String) -> Result<String, String> {
    run_blocking(move || open_manager()?.screen_password(&name, &instance).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn open_embedded_vnc(
    name: String, instance: String, running_pid: Option<i32>, address: String, request: u32,
    pool: State<'_, VncProxyPool>,
) -> Result<EmbeddedVncSession, String> {
    let cancel = pool.begin(request);
    let (ip, username, password) = run_blocking(move || {
        open_manager()?.remote_desktop_checked(&name, Some((&instance, running_pid, &address)))
            .map_err(|e| e.to_string())
    }).await?;
    let ws_url = vnc_proxy::open(format!("{ip}:5900"), cancel).await?;
    Ok(EmbeddedVncSession {
        ws_url,
        username,
        password,
        ip,
    })
}

#[tauri::command]
async fn close_embedded_vnc(request: u32, pool: State<'_, VncProxyPool>) -> Result<(), String> {
    pool.close(Some(request));
    Ok(())
}

#[derive(Serialize)]
struct InboxItem {
    name: String,
    size: Option<u64>,
    modified: i64,
}

fn inbox_dir(name: &str) -> Result<std::path::PathBuf, String> {
    let mgr = open_manager()?;
    let reg = cabin_core::Registry::load(&mgr.paths).map_err(|e| e.to_string())?;
    if Path::new(name).file_name() != Some(std::ffi::OsStr::new(name)) || !reg.cabins.contains_key(name) {
        return Err("未找到该计算舱，请刷新后重试。".into());
    }
    Ok(mgr.paths.cabin_artifacts(name))
}

// Only inspect the inbox root. Never open guest files or follow guest links.
fn inbox_items(dir: &Path) -> std::io::Result<Vec<InboxItem>> {
    let mut items = Vec::new();
    match dir.symlink_metadata() {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(items),
        Ok(meta) if !meta.is_dir() => return Err(std::io::ErrorKind::InvalidInput.into()),
        Err(err) => return Err(err),
        _ => {}
    }
    for entry in dir.read_dir()? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') { continue; }
        let meta = match entry.metadata() {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            other => other?,
        };
        if !meta.is_file() && !meta.is_dir() { continue; }
        items.push(InboxItem { name, size: meta.is_file().then_some(meta.len()), modified: meta.mtime() });
        items.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
        items.truncate(3);
    }
    Ok(items)
}

#[tauri::command]
async fn recent_inbox(name: String) -> Result<Vec<InboxItem>, String> {
    run_blocking(move || inbox_items(&inbox_dir(&name)?).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn open_artifacts_folder(name: String) -> Result<String, String> {
    run_blocking(move || {
        let dir = inbox_dir(&name)?;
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

#[derive(Serialize)]
struct CachedThumb { id: String, url: String }

fn encode_image_data_url(path: &Path) -> Result<CachedThumb, String> {
    use cabin_core::manager::preview_id;
    let thumbnail = path.extension().is_none_or(|e| e != "png");
    let limit = cabin_core::ssh::SshTarget::preview_limit(thumbnail) as u64;
    let file = File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > limit { return Err("预览文件过大或不可读取".into()); }
    let id = preview_id(&meta);
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&file).take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 != meta.len() || preview_id(&file.metadata().map_err(|e| e.to_string())?) != id {
        return Err("预览已变化，请重新读取".into());
    }
    cabin_core::ssh::SshTarget::validate_preview(&bytes, thumbnail).map_err(|e| e.to_string())?;
    let mime = if thumbnail { "image/jpeg" } else { "image/png" };
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(CachedThumb { id, url: format!("data:{mime};base64,{b64}") })
}

#[tauri::command]
async fn capture_cabin_thumb(name: String) -> Result<(), String> {
    run_blocking(move || {
        open_manager()?.screen_thumb(&name).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn read_cached_thumb(name: String) -> Result<Option<CachedThumb>, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let Some((path, verified_id)) = mgr.cached_preview(&name).map_err(|e| e.to_string())? else { return Ok(None) };
        let image = encode_image_data_url(&path)?;
        if image.id != verified_id { return Err("预览已变化，请重新读取".into()); }
        Ok(Some(image))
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
async fn get_cabin_network(name: String) -> Result<NetworkState, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        mgr.network_state(&name).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn heal_cabin_network(name: String) -> Result<NetworkState, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.ensure_network(&name);
        mgr.record_activity(
            "desktop",
            "network_heal",
            Some(&name),
            res.as_ref().map(|s| s.online).unwrap_or(false),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(s) => s.summary.clone(),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn list_cabin_events(cabin: Option<String>, limit: Option<usize>) -> Result<Vec<CabinEvent>, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        Ok(mgr.list_events(cabin.as_deref(), limit.unwrap_or(40)))
    })
    .await
}

#[tauri::command]
async fn detect_mcp_clients() -> Result<Vec<McpClientStatus>, String> {
    run_blocking(|| core_detect_mcp_clients().map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn configure_mcp_client(client_id: String, enable: bool) -> Result<McpClientStatus, String> {
    run_blocking(move || {
        let res = core_configure_mcp_client(&client_id, enable);
        if let Ok(mgr) = open_manager() {
            mgr.record_activity(
                "desktop",
                if enable { "mcp_connect" } else { "mcp_disconnect" },
                None,
                res.is_ok(),
                0,
                format!(
                    "{} {}",
                    if enable { "写入 MCP 配置" } else { "移除 MCP 配置" },
                    client_id
                ),
            );
        }
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn plan_preparation(kind: preparation::Kind) -> Result<preparation::Plan, String> {
    run_blocking(move || preparation::plan(kind)).await
}

#[tauri::command]
async fn run_preparation(id: u32, progress: tauri::ipc::Channel<u8>) -> Result<bool, String> {
    run_blocking(move || preparation::run(id, progress)).await
}

#[tauri::command]
fn cancel_preparation(id: u32) -> Result<(), String> {
    preparation::cancel(id)
}

#[tauri::command]
async fn check_update() -> Result<release::Release, String> {
    run_blocking(release::latest).await
}

#[tauri::command]
async fn open_release(version: String) -> Result<(), String> {
    run_blocking(move || release::open(&version)).await
}

#[tauri::command]
async fn inspect_cli() -> Result<cli_delivery::Delivery, String> {
    run_blocking(cli_delivery::inspect).await
}

#[tauri::command]
async fn apply_cli(rollback: bool, expected: Option<String>, target: String, backup: Option<String>) -> Result<cli_delivery::Delivery, String> {
    run_blocking(move || cli_delivery::apply(rollback, expected, target, backup)).await
}

#[tauri::command]
async fn test_mcp_server(entry: String, expected: Option<String>) -> Result<McpProbeResult, String> {
    run_blocking(move || cli_delivery::probe(entry, expected)).await
}

#[derive(Debug, Clone, Serialize)]
struct TerminalExecResult {
    exit_code: i32,
    stdout: String,
    stderr: String,
    cwd: String,
    duration_ms: u64,
}

const PWD_MARKER: &str = "__CABIN_PWD__:";

fn extract_pwd_marker(stdout: &str, fallback: &str) -> (String, String) {
    let mut lines: Vec<&str> = stdout.lines().collect();
    if let Some(pos) = lines.iter().rposition(|l| l.starts_with(PWD_MARKER)) {
        let raw_pwd = lines[pos].trim_start_matches(PWD_MARKER).trim().to_string();
        lines.remove(pos);
        let clean = lines.join("\n");
        let pretty = if raw_pwd.starts_with("/Users/") {
            let parts: Vec<&str> = raw_pwd.splitn(4, '/').collect();
            if parts.len() == 3 {
                "~".to_string()
            } else if parts.len() == 4 {
                format!("~/{}", parts[3])
            } else {
                raw_pwd
            }
        } else if raw_pwd.is_empty() {
            fallback.to_string()
        } else {
            raw_pwd
        };
        return (clean, pretty);
    }
    (stdout.to_string(), fallback.to_string())
}

#[tauri::command]
async fn detect_skill_targets() -> Result<Vec<SkillTargetStatus>, String> {
    run_blocking(|| core_detect_skill_targets().map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn install_cabin_skill(target_id: String) -> Result<Vec<SkillTargetStatus>, String> {
    run_blocking(move || {
        let res = core_install_cabin_skill(&target_id);
        if let Ok(mgr) = open_manager() {
            mgr.record_activity(
                "desktop",
                "skill_install",
                None,
                res.is_ok(),
                0,
                format!("安装/更新 Cabin Skill ({target_id})"),
            );
        }
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn get_skill_markdown() -> Result<String, String> {
    Ok(embedded_skill_markdown().to_string())
}

#[tauri::command]
async fn bootstrap_host_env() -> Result<BootstrapReport, String> {
    run_blocking(|| core_bootstrap_host_env().map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn open_ssh_terminal(name: String) -> Result<String, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let ssh_cmd = mgr.ssh_terminal_command(&name).map_err(|e| e.to_string())?;

        let script = format!(
            "tell application \"Terminal\"\n  activate\n  do script \"{}\"\nend tell",
            ssh_cmd.replace('\\', "\\\\").replace('"', "\\\"")
        );
        let out = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(ssh_cmd)
    })
    .await
}

#[tauri::command]
async fn exec_cabin_command(
    name: String,
    command: String,
    cwd: Option<String>,
    forward_agent: bool,
) -> Result<TerminalExecResult, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let prev_cwd = cwd.clone().unwrap_or_else(|| "~".into());
        let wrapped = format!(
            "{{ {command} ; }}; __ec=$?; printf '\\n{PWD_MARKER}%s\\n' \"$PWD\"; exit $__ec"
        );
        let cwd_arg = cwd.as_deref().filter(|s| !s.trim().is_empty() && *s != "~");
        let res = mgr.exec_with_options(&name, &wrapped, forward_agent, cwd_arg, Some(120));
        let elapsed = t0.elapsed().as_millis() as u64;
        mgr.record_execution("desktop", "exec", &name, t0, &res);
        let out = res.map_err(|e| match e {
            cabin_core::CabinError::HostProxyInterrupted(_) =>
                "本次命令未执行。原代理连接不可用或配置已变更，请检查连接后重试。".to_string(),
            _ => e.to_string(),
        })?;
        let (clean_stdout, next_cwd) = extract_pwd_marker(&out.stdout, &prev_cwd);
        Ok(TerminalExecResult {
            exit_code: out.exit_code,
            stdout: clean_stdout,
            stderr: out.stderr,
            cwd: next_cwd,
            duration_ms: elapsed,
        })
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

/// 轻量文件指纹（兼容原子 rename 替换，零外部 watcher 依赖）
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileFingerprint {
    exists: bool,
    len: u64,
    mtime_nanos: u128,
    ino: u64,
}

fn file_fingerprint(path: &Path) -> FileFingerprint {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let mtime_nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            FileFingerprint {
                exists: true,
                len: meta.len(),
                mtime_nanos,
                ino: meta.ino(),
            }
        }
        Err(_) => FileFingerprint {
            exists: false,
            len: 0,
            mtime_nanos: 0,
            ino: 0,
        },
    }
}

// Consume complete records only. The descriptor and end bound were captured
// together, so later appends or renames cannot enter this batch.
fn read_event_batch(bytes: &[u8], offset: &mut usize, replaced: &[u8], events: &mut Vec<CabinEvent>) {
    // A rewritten segment can retain any subset of the consumed records, even
    // in a different order. Count occurrences so a repeated new action survives.
    let mut retained = std::collections::HashMap::new();
    for line in replaced.split_inclusive(|b| *b == b'\n') {
        *retained.entry(line).or_insert(0usize) += 1;
    }
    for line in bytes[*offset..].split_inclusive(|b| *b == b'\n') {
        if !line.ends_with(b"\n") { break; }
        *offset += line.len();
        if let Some(count) = retained.get_mut(line).filter(|count| **count > 0) {
            *count -= 1;
            continue;
        }
        if let Ok(event) = serde_json::from_slice::<CabinEvent>(line) {
            events.push(event.for_display());
        }
    }
}

struct Segment {
    // Pin the inode until the next snapshot. Retain at most MAX_EVENTS_BYTES
    // per segment to distinguish append from truncate-and-refill exactly.
    _file: File,
    stamp: (u64, i64, i64),
    bytes: std::sync::Arc<Vec<u8>>,
    offset: usize,
}

#[derive(Default)]
struct EventCursor {
    positions: std::collections::HashMap<(u64, u64), Segment>,
    // Publication identity survives gaps, rewrites and changes of inode. Keep
    // at least one full journal's worth of IDs, including the startup baseline.
    outcomes: std::collections::HashSet<std::sync::Arc<str>>,
    order: std::collections::VecDeque<std::sync::Arc<str>>,
    history_bytes: usize,
}

impl EventCursor {
    fn consume(&mut self, events: Vec<CabinEvent>) -> StateChangePayload {
        use cabin_core::events::{EVENT_SEGMENTS, MAX_EVENTS_BYTES};
        let mut batch = StateChangePayload { reason: "events".into(), ..Default::default() };
        for event in events {
            if matches!(event.action.as_str(), "screen" | "cabin_screenshot") {
                if let Some(name) = &event.cabin {
                    let outcome = if event.ok {
                        event.preview_id.as_deref().filter(|s| !s.is_empty()).map(|id| format!("ok\0{name}\0{id}"))
                    } else if let Some(id) = &event.attempt_id {
                        Some(format!("err\0{name}\0{id}"))
                    } else {
                        // Pre-upgrade writers supplied no failure identity.
                        serde_json::to_string(&event).ok()
                    };
                    if let Some(outcome) = outcome {
                        let key: std::sync::Arc<str> = outcome.into();
                        if !self.outcomes.insert(key.clone()) { continue; }
                        self.history_bytes += key.len() + 64;
                        self.order.push_back(key);
                        while self.history_bytes > EVENT_SEGMENTS * MAX_EVENTS_BYTES as usize {
                            let Some(expired) = self.order.pop_front() else { break };
                            self.history_bytes -= expired.len() + 64;
                            self.outcomes.remove(&expired);
                        }
                        if event.ok {
                            batch.failed_previews.remove(name);
                            batch.preview_events.push(event.clone());
                        } else {
                            batch.failed_previews.insert(name.clone());
                        }
                    }
                }
            }
            batch.latest_event = Some(event);
        }
        batch
    }

    fn new(paths: &cabin_core::CabinPaths) -> std::io::Result<Self> {
        let mut cursor = Self::default();
        cursor.poll(paths)?;
        Ok(cursor)
    }

    fn poll(&mut self, paths: &cabin_core::CabinPaths) -> std::io::Result<Option<StateChangePayload>> {
        let mut next = std::collections::HashMap::new();
        let mut events = Vec::new();
        let mut changed = false;
        for (mut file, end) in cabin_core::events::event_files(paths)? {
            let meta = file.metadata()?;
            let key = (meta.dev(), meta.ino());
            let stamp = (end, meta.ctime(), meta.ctime_nsec());
            let old = self.positions.get(&key);
            if let Some(prev) = old.filter(|p| p.stamp == stamp) {
                next.insert(key, Segment { _file: file, stamp, bytes: prev.bytes.clone(), offset: prev.offset });
                continue;
            }
            let start = end.saturating_sub(cabin_core::events::MAX_EVENTS_BYTES);
            let mut bytes = vec![0; (end - start) as usize];
            file.seek(SeekFrom::Start(start))?;
            file.read_exact(&mut bytes)?;
            let mut offset = 0;
            let mut replaced = &[][..];
            if let Some(prev) = old {
                let skipped = start.saturating_sub(prev.stamp.0 - prev.bytes.len() as u64) as usize;
                if skipped <= prev.offset && bytes.starts_with(&prev.bytes[skipped..prev.offset]) {
                    offset = prev.offset - skipped;
                } else {
                    replaced = &prev.bytes[..prev.offset];
                }
            }
            if offset < bytes.len() {
                read_event_batch(&bytes, &mut offset, replaced, &mut events);
                changed = true;
            }
            next.insert(key, Segment { _file: file, stamp, bytes: bytes.into(), offset });
        }
        self.positions = next;
        Ok(changed.then(|| self.consume(events)))
    }
}

// None invalidates the baseline. The next successful observation must be
// delivered even when it equals the last signature before an event or error.
fn runtime_changed(last: &mut Option<String>, current: Option<String>) -> bool {
    let changed = current.is_some() && current != *last;
    *last = current;
    changed
}

fn runtime_state_signature() -> Option<String> {
    let mgr = CabinManager::open().ok()?;
    let cabins = mgr.desktop_overview().ok()?;
    let mut parts: Vec<String> = cabins
        .into_iter()
        .map(|c| {
            format!(
                "{}:{}:{}:{}:{}:{}",
                c.name,
                c.preview_unreadable,
                c.running,
                c.ip.unwrap_or_default(),
                c.snapshots.len(),
                c.preview_id.unwrap_or_default()
            )
        })
        .collect();
    parts.sort();
    Some(parts.join("|"))
}

/// 跨进程实时状态推送器：监听 MCP / CLI / Supervisor 对 registry.json 与 events.jsonl 的变更，
/// 毫秒级主动向桌面总控台推送 `cabin:state-changed` 事件，彻底消除 MCP 操作后窗口滞后。
fn spawn_state_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(paths) = cabin_core::CabinPaths::resolve() else {
            return;
        };
        let reg_path = paths.registry_file();
        let mut last_reg = file_fingerprint(&reg_path);
        let mut cursor = EventCursor::new(&paths).ok();
        let mut last_runtime = None;
        let mut ticks: u32 = 0;

        loop {
            tokio::time::sleep(Duration::from_millis(350)).await;
            ticks = ticks.wrapping_add(1);

            let cur_reg = file_fingerprint(&reg_path);
            if cursor.is_none() { cursor = EventCursor::new(&paths).ok(); }
            let changes = cursor.as_mut().and_then(|c| c.poll(&paths).ok().flatten());
            if cur_reg != last_reg || changes.is_some() {
                let mut batch = changes.unwrap_or_else(|| StateChangePayload {
                    reason: "registry".into(), ..Default::default()
                });
                if cur_reg != last_reg {
                    // Never hide a lifecycle change behind an unrelated audit event.
                    batch.reason = "registry".into();
                    last_reg = cur_reg;
                    last_runtime = None;
                }
                let _ = app.emit("cabin:state-changed", batch);
            }

            // 每 ~4.2 秒低频兜底一次真实运行态（兜住直接 tart 命令行或进程意外退出的变更）
            if ticks.is_multiple_of(12) {
                let current = tauri::async_runtime::spawn_blocking(runtime_state_signature)
                    .await.ok().flatten();
                if runtime_changed(&mut last_runtime, current) {
                    let _ = app.emit("cabin:state-changed", StateChangePayload {
                        reason: "runtime".into(), ..Default::default()
                    });
                }
            }
        }
    });
}

/// 后台网络自愈守护：自动保持所有运行中计算舱与宿主机代理外网一致（休眠唤醒/代理重启无感自愈）
fn spawn_network_supervisor() {
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(3)).await;
        loop {
            let _ = tauri::async_runtime::spawn_blocking(|| {
                if let Ok(mgr) = CabinManager::open() {
                    if let Ok(cabins) = mgr.desktop_overview() {
                        for c in cabins.into_iter().filter(|c| c.running) {
                            if let Ok(state) = mgr.network_state(&c.name) {
                                if state.mode == "tunnel_missing" {
                                    let t0 = Instant::now();
                                    let healed = mgr.ensure_network(&c.name);
                                    if let Ok(new_state) = healed {
                                        mgr.record_activity(
                                            "supervisor",
                                            "network_auto_heal",
                                            Some(&c.name),
                                            new_state.online,
                                            t0.elapsed().as_millis() as u64,
                                            new_state.summary,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            })
            .await;
            tokio::time::sleep(Duration::from_secs(45)).await;
        }
    });
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "打开 Cabin", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 Cabin", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Cabin")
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

    if let Ok(template_icon) = Image::from_bytes(TRAY_TEMPLATE_PNG) {
        builder = builder.icon_templated(template_icon);
    } else if let Some(icon) = app.default_window_icon() {
        builder = builder.icon_templated(icon.clone());
    }
    let _ = builder.build(app)?;
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .manage(VncProxyPool::default())
        .setup(|app| {
            let _ = setup_tray(app);
            spawn_state_watcher(app.handle().clone());
            spawn_network_supervisor();
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    window.state::<VncProxyPool>().close(None);
                    let _ = window.emit("cabin:state-changed", StateChangePayload { reason: "window-hidden".into(), ..Default::default() });
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_overview,
            create_cabin,
            check_start_proxy_risk,
            start_cabin,
            save_desktop_mode,
            stop_cabin,
            snapshot_cabin,
            rollback_cabin,
            delete_cabin,
            open_cabin_desktop,
            focus_native_window,
            open_embedded_vnc,
            verify_login,
            login_public_key,
            read_screen_password,
            close_embedded_vnc,
            open_artifacts_folder,
            recent_inbox,
            capture_cabin_thumb,
            read_cached_thumb,
            probe_guest_health,
            get_cabin_network,
            heal_cabin_network,
            list_cabin_events,
            plan_preparation,
            run_preparation,
            cancel_preparation,
            check_update,
            open_release,
            inspect_cli,
            apply_cli,
            detect_mcp_clients,
            configure_mcp_client,
            test_mcp_server,
            detect_skill_targets,
            install_cabin_skill,
            get_skill_markdown,
            bootstrap_host_env,
            open_ssh_terminal,
            exec_cabin_command,
        ]);

    match builder.build(tauri::generate_context!()) {
        Ok(app) => app.run(|_, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                preparation::stop_before_exit();
            }
        }),
        Err(e) => eprintln!("Cabin desktop exited with error: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn inbox_metadata_only() {
        let root = std::env::temp_dir().join(format!("cabin-inbox-{}", std::process::id()));
        let dir = root.join("inbox");
        assert!(inbox_items(&dir).unwrap().is_empty());
        std::fs::create_dir_all(dir.join("folder")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("link")).unwrap();
        assert!(inbox_items(&dir.join("link")).is_err());
        std::fs::write(dir.join(".hidden"), b"hidden").unwrap();
        assert!(inbox_items(&dir).unwrap()[0].size.is_none());
        for n in 1..=4 {
            let file = File::create(dir.join(n.to_string())).unwrap();
            file.set_len(n).unwrap();
            file.set_modified(std::time::SystemTime::now() + Duration::from_secs(n * 10)).unwrap();
        }
        let items = inbox_items(&dir).unwrap();
        assert_eq!(items.iter().map(|v| v.size).collect::<Vec<_>>(), [Some(4), Some(3), Some(2)]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runtime_recovery_after_missing_sample() {
        let healthy = || Some("demo:true:version1".to_owned());
        let mut previous = None;
        assert!(runtime_changed(&mut previous, healthy()));
        assert!(!runtime_changed(&mut previous, healthy()));
        assert!(!runtime_changed(&mut previous, None));
        assert!(runtime_changed(&mut previous, healthy()));
        assert!(runtime_changed(&mut previous, Some("demo:false".into())));
        assert!(runtime_changed(&mut previous, Some(String::new())));
    }

    #[test]
    fn desktop_skill_delivery() {
        let dir = std::env::temp_dir().join(format!("cabin-skill-{}", std::process::id()));
        std::fs::create_dir(&dir).expect("isolated home");
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "tests::skill_commands_in_isolated_home"])
            .env("HOME", &dir).env("CABIN_HOME", dir.join(".cabin"))
            .status().unwrap();
        assert!(status.success());
        for target in [".agents/skills", ".claude/skills", ".pi/agent/skills"] {
            let file = dir.join(target).join("cabin/SKILL.md");
            assert_eq!(std::fs::read_to_string(file).unwrap(), include_str!("../../../skills/cabin/SKILL.md"));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "called by desktop_skill_delivery with a temporary HOME"]
    fn skill_commands_in_isolated_home() {
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap());
        assert_eq!(home.parent(), Some(std::env::temp_dir().as_path()));
        assert!(home.file_name().unwrap().to_string_lossy().starts_with("cabin-skill-"));
        tauri::async_runtime::block_on(async {
            let md = get_skill_markdown().await.unwrap();
            assert_eq!(md, include_str!("../../../skills/cabin/SKILL.md"));
            assert!(md.contains("preview_path") && !md.contains("previews/<name>.png"));
            let targets = install_cabin_skill("all".into()).await.unwrap();
            assert_eq!(targets.len(), 3);
            assert!(targets.iter().all(|t| t.installed && t.up_to_date));
        });
    }

    #[test]
    fn fingerprint_detects_atomic_rename_replacement() {
        let dir = std::env::temp_dir().join(format!("cabin-watch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");

        let target = dir.join("registry.json");
        assert!(!file_fingerprint(&target).exists);

        std::fs::write(&target, "{\"v\":1}").expect("write v1");
        let fp1 = file_fingerprint(&target);
        assert!(fp1.exists);

        let tmp = dir.join("registry.json.tmp");
        std::fs::write(&tmp, "{\"v\":2}").expect("write v2");
        std::fs::rename(&tmp, &target).expect("atomic rename");
        let fp2 = file_fingerprint(&target);
        assert_ne!(fp1, fp2, "原子 rename 替换（即使字节长度相同）必须变更文件指纹");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cursor_does_not_replay_retained_segments() {
        use cabin_core::events::{append_event, record_event};
        let dir = std::env::temp_dir().join(format!("cabin-missing-active-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let active = paths.events_log();
        let publish = |id: &str| append_event(&paths, &CabinEvent {
            ts: 1, caller: "mcp".into(), action: "cabin_screenshot".into(), cabin: Some("alpha".into()),
            ok: true, duration_ms: 1, summary: "test".into(), preview_id: Some(id.into()), attempt_id: None,
        });
        publish("historical");
        std::fs::rename(&active, active.with_extension("jsonl.1")).unwrap();
        let mut cursor = EventCursor::new(&paths).unwrap();
        for id in ["initial", "after-cleanup", "between-polls"] {
            if id != "between-polls" { assert!(cursor.poll(&paths).unwrap().is_none()); }
            record_event(&paths, "mcp", "cabin_status", Some("alpha"), true, 1, "status");
            let batch = cursor.poll(&paths).unwrap().unwrap();
            assert_eq!(batch.latest_event.unwrap().action, "cabin_status");
            assert!(batch.preview_events.is_empty());
            publish(id);
            let batch = cursor.poll(&paths).unwrap().unwrap();
            assert_eq!(batch.preview_events.len(), 1);
            assert_eq!(batch.preview_events[0].preview_id.as_deref(), Some(id));
            assert!(cursor.poll(&paths).unwrap().is_none());
            std::fs::remove_file(&active).unwrap();
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cursor_handles_in_place_refill() {
        use cabin_core::events::{append_event, record_event};
        let dir = std::env::temp_dir().join(format!("cabin-refill-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let active = paths.events_log();
        let refill = |id: &str, size: usize| {
            append_event(&paths, &CabinEvent {
                ts: 1, caller: "cli".into(), action: "screen".into(), cabin: Some("alpha".into()),
                ok: true, duration_ms: 1, summary: "x".repeat(size), preview_id: Some(id.into()), attempt_id: None,
            });
            record_event(&paths, "mcp", "cabin_screenshot", Some(id), false, 1, "failure");
        };
        refill("old", 12);
        std::fs::rename(&active, active.with_extension("jsonl.1")).unwrap();
        refill("one", 12);
        let mut cursor = EventCursor::new(&paths).unwrap();
        for (id, size) in [("two", 12), ("big", 60), ("end", 4)] {
            let before = active.metadata().unwrap();
            std::fs::File::create(&active).unwrap();
            refill(id, size);
            let after = active.metadata().unwrap();
            assert_eq!(before.ino(), after.ino());
            assert_eq!(after.len().cmp(&before.len()), size.cmp(&12));
            let batch = cursor.poll(&paths).unwrap().unwrap();
            assert_eq!(batch.preview_events.len(), 1);
            assert_eq!(batch.preview_events[0].preview_id.as_deref(), Some(id));
            assert_eq!(batch.failed_previews, [id.to_string()].into());
            assert!(cursor.poll(&paths).unwrap().is_none());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cursor_preserves_consumed_publications() {
        let dir = std::env::temp_dir().join(format!("cabin-retained-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let active = paths.events_log();
        let mut cursor = EventCursor::new(&paths).unwrap();
        let line = |action: &str, id: &str| {
            let event = CabinEvent {
                ts: 1, caller: "cli".into(), action: action.into(), cabin: Some("alpha".into()),
                ok: true, duration_ms: 1, summary: id.into(), preview_id: (action == "screen").then(|| id.into()), attempt_id: None,
            };
            serde_json::to_string(&event).unwrap() + "\n"
        };
        let a = line("screen", "A");
        let b = line("exec", "B");
        let c = line("exec", "C");
        let d = line("screen", "D");
        let mut notified = Vec::new();
        for (content, expected) in [
            (format!("{a}{b}"), vec!["A"]),
            (format!("{a}{c}"), vec![]),
            (format!("{a}{b}{c}"), vec![]),
            (a.clone(), vec![]),
            (format!("{b}{a}{d}"), vec!["D"]),
            (format!("{d}{a}"), vec![]),
        ] {
            std::fs::write(&active, content).unwrap();
            let batch = cursor.poll(&paths).unwrap().unwrap_or_default();
            let actual: Vec<_> = batch.preview_events.into_iter().map(|e| e.preview_id.unwrap()).collect();
            assert_eq!(actual, expected);
            notified.extend(actual);
            assert!(cursor.poll(&paths).unwrap().is_none());
        }
        assert_eq!(notified, ["A", "D"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn publication_identity_survives_empty_poll_and_replacement() {
        let dir = std::env::temp_dir().join(format!("cabin-journal-gap-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let active = paths.events_log();
        let mut cursor = EventCursor::new(&paths).unwrap();
        let line = |id: &str| serde_json::to_string(&CabinEvent {
            ts: 1, caller: "cli".into(), action: "screen".into(), cabin: Some("alpha".into()),
            ok: true, duration_ms: 1, summary: "test".into(), preview_id: Some(id.into()), attempt_id: None,
        }).unwrap() + "\n";
        let (a, d) = (line("A"), line("D"));
        let poll = |cursor: &mut EventCursor| cursor.poll(&paths).unwrap().unwrap_or_default()
            .preview_events.into_iter().map(|e| e.preview_id.unwrap()).collect::<Vec<_>>();
        std::fs::write(&active, &a).unwrap();
        let mut ids = poll(&mut cursor);
        let mut restarted = EventCursor::new(&paths).unwrap();
        let inode = active.metadata().unwrap().ino();
        for content in ["", &a] {
            std::fs::write(&active, content).unwrap();
            assert_eq!(active.metadata().unwrap().ino(), inode);
            ids.extend(poll(&mut cursor));
            assert!(poll(&mut restarted).is_empty());
        }
        let tmp = active.with_extension("new");
        std::fs::write(&tmp, &a).unwrap();
        std::fs::rename(tmp, &active).unwrap();
        assert_ne!(active.metadata().unwrap().ino(), inode);
        ids.extend(poll(&mut cursor));
        assert!(poll(&mut restarted).is_empty());
        std::fs::write(&active, format!("{a}{d}")).unwrap();
        ids.extend(poll(&mut cursor));
        assert_eq!(poll(&mut restarted), ["D"]);
        assert_eq!(ids, ["A", "D"]);
        assert!(poll(&mut cursor).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failure_history_does_not_cancel_success() {
        use cabin_core::events::record_event;
        let dir = std::env::temp_dir().join(format!("cabin-outcomes-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let active = paths.events_log();
        let mut cursor = EventCursor::new(&paths).unwrap();
        let fail = || record_event(&paths, "mcp", "cabin_screenshot", Some("alpha"), false, 1, "failed");
        fail();
        cabin_core::events::record_event(&paths, "cli", "exec", Some("alpha"), true, 1, "ordinary");
        let mut journal = std::fs::read_to_string(&active).unwrap();
        journal.push_str("{\"ts\":1,\"caller\":\"cli\",\"action\":\"screen\",\"cabin\":\"alpha\",\"ok\":true,\"duration_ms\":1,\"summary\":\"success\",\"preview_id\":\"A\"}\n");
        std::fs::write(&active, &journal).unwrap();
        let batch = cursor.poll(&paths).unwrap().unwrap();
        assert!(batch.failed_previews.is_empty());
        assert_eq!(batch.preview_events[0].preview_id.as_deref(), Some("A"));
        for mode in ["gap", "rename", "refill"] {
            match mode {
                "gap" => {
                    std::fs::write(&active, b"").unwrap();
                    assert!(cursor.poll(&paths).unwrap().is_none());
                    std::fs::write(&active, &journal).unwrap();
                }
                "rename" => {
                    let tmp = active.with_extension("tmp");
                    std::fs::write(&tmp, &journal).unwrap();
                    std::fs::rename(tmp, &active).unwrap();
                }
                _ => std::fs::write(&active, journal.replace("ordinary", "other")).unwrap(),
            }
            let replay = cursor.poll(&paths).unwrap().unwrap_or_default();
            assert!(replay.failed_previews.is_empty(), "{mode} replayed failure");
            assert!(replay.preview_events.is_empty());
        }
        fail();
        let batch = cursor.poll(&paths).unwrap().unwrap();
        assert!(batch.failed_previews.contains("alpha"));
        assert!(batch.preview_events.is_empty());
        assert!(cursor.poll(&paths).unwrap().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_publications_survive_rotation_once() {
        use cabin_core::events::append_event;
        let dir = std::env::temp_dir().join(format!("cabin-rotation-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let mut cursor = EventCursor::new(&paths).expect("cursor");
        for round in 0..2 {
            let mut expected = Vec::new();
            std::thread::scope(|scope| {
                for i in 0..12 {
                    let paths = &paths;
                    let (caller, action) = [("cli","screen"), ("mcp","cabin_screenshot"), ("desktop","start")][i % 3];
                    if i % 3 != 2 { expected.extend((0..48).map(|j| format!("{round}:{i}:{j}"))); }
                    scope.spawn(move || {
                        for j in 0..48 {
                            append_event(paths, &CabinEvent {
                                ts: 1, caller: caller.into(), action: action.into(), cabin: Some("alpha".into()),
                                ok: true, duration_ms: 0, summary: "x".repeat(9000),
                                preview_id: (i % 3 != 2).then(|| format!("{round}:{i}:{j}")), attempt_id: None,
                            });
                        }
                    });
                }
            });
            assert!(paths.events_log().with_extension("jsonl.1").exists());
            let changes = cursor.poll(&paths).expect("poll").expect("batch");
            let mut actual: Vec<_> = changes.preview_events.into_iter().map(|e| e.preview_id.expect("id")).collect();
            expected.sort(); actual.sort();
            assert_eq!(actual, expected);
            assert!(cursor.poll(&paths).expect("second poll").is_none());
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn stalled_reader_does_not_disable_retention_or_block_writers() {
        use cabin_core::events::{append_event, event_files, lock_events, EVENT_SEGMENTS, MAX_EVENTS_BYTES};
        let dir = std::env::temp_dir().join(format!("cabin-stalled-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let mut cursor = EventCursor::new(&paths).expect("start");
        let mut event = CabinEvent {
            ts: 1, caller: "cli".into(), action: "screen".into(), cabin: Some("alpha".into()),
            ok: true, duration_ms: 0, summary: "x".repeat(15000), preview_id: Some("expired".into()), attempt_id: None,
        };
        append_event(&paths, &event);
        event.action = "exec".into();
        for _ in 0..1024 { append_event(&paths, &event); }
        event.action = "screen".into();
        event.preview_id = Some("current".into());
        append_event(&paths, &event);
        let files = event_files(&paths).expect("snapshot");
        assert_eq!(files.len(), EVENT_SEGMENTS);
        assert!(files.iter().all(|(_, len)| *len <= MAX_EVENTS_BYTES));
        let publications = cursor.poll(&paths).expect("poll").expect("batch").preview_events;
        assert_eq!(publications.len(), 1);
        assert_eq!(publications[0].preview_id.as_deref(), Some("current"));
        assert!(cursor.poll(&paths).expect("repeat").is_none());
        let guard = lock_events(&paths).expect("hold writer");
        let start = Instant::now();
        assert_eq!(lock_events(&paths).expect_err("timeout").kind(), std::io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(2));
        drop(guard);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn partial_record_does_not_swallow_recovered_publication() {
        let dir = std::env::temp_dir().join(format!("cabin-partial-{}", std::process::id()));
        let paths = cabin_core::CabinPaths::from_root(dir.clone());
        let mut cursor = EventCursor::new(&paths).expect("cursor");
        std::fs::write(paths.events_log(), b"{\"caller\":").expect("broken tail");
        assert!(cursor.poll(&paths).expect("poll").expect("partial").preview_events.is_empty());
        cabin_core::events::append_event(&paths, &CabinEvent {
            ts: 1, caller: "cli".into(), action: "screen".into(), cabin: Some("alpha".into()),
            ok: true, duration_ms: 1, summary: "test".into(), preview_id: Some("recovered".into()), attempt_id: None,
        });
        let batch = cursor.poll(&paths).expect("poll").expect("recovery");
        assert_eq!(batch.preview_events.len(), 1);
        assert_eq!(batch.preview_events[0].preview_id.as_deref(), Some("recovered"));
        assert!(cursor.poll(&paths).expect("poll").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bounded_cache_read_binds_bytes_to_version() {
        let path = std::env::temp_dir().join(format!("cabin-legacy-{}.png", std::process::id()));
        File::create(&path).expect("cache").set_len(64 << 20).expect("oversized");
        assert!(encode_image_data_url(&path).is_err());
        std::fs::write(&path, TRAY_TEMPLATE_PNG).expect("valid cache");
        let image = encode_image_data_url(&path).expect("read");
        assert_eq!(image.id, cabin_core::manager::preview_id(&path.metadata().expect("stat")));
        assert_eq!(image.url, format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(TRAY_TEMPLATE_PNG)));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn read_last_event_extracts_latest_mcp_record() {
        let dir = std::env::temp_dir().join(format!("cabin-lastev-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let log = dir.join("events.jsonl");

        let mut f = File::create(&log).expect("create log");
        writeln!(
            f,
            r#"{{"ts":1,"caller":"cli","action":"start","cabin":"alpha","ok":true,"duration_ms":100,"summary":"started"}}"#
        )
        .expect("write line 1");
        writeln!(
            f,
            r#"{{"ts":2,"caller":"mcp","action":"cabin_exec","cabin":"alpha","ok":true,"duration_ms":35,"summary":"$ ls"}}"#
        )
        .expect("write line 2");

        let read = |offset: &mut usize| {
            let mut events = Vec::new();
            read_event_batch(&std::fs::read(&log).expect("log"), offset, &[], &mut events);
            EventCursor::default().consume(events)
        };
        let last = read(&mut 0).latest_event.expect("should read latest event");
        assert_eq!(last.caller, "mcp");
        assert_eq!(last.action, "cabin_exec");
        assert_eq!(last.cabin.as_deref(), Some("alpha"));
        let mut offset = file_fingerprint(&log).len as usize;
        for (caller, action, ok) in [("cli", "screen", true), ("mcp", "cabin_screenshot", true),
            ("mcp", "cabin_screenshot", false), ("cli", "screen_export", true)] {
            let mut event = last.clone();
            event.caller = caller.into();
            event.action = action.into();
            event.ok = ok;
            event.preview_id = Some(format!("new-{caller}"));
            writeln!(f, "{}", serde_json::to_string(&event).expect("serialize")).expect("append");
            if action == "screen" {
                event.caller = "mcp".into();
                event.action = "cabin_screenshot".into();
                event.preview_id = None;
                writeln!(f, "{}", serde_json::to_string(&event).unwrap()).unwrap();
            }
        }
        let batch = read(&mut offset);
        assert_eq!(batch.latest_event.expect("export").action, "screen_export");
        assert!(batch.failed_previews.contains("alpha"));
        let published = batch.preview_events;
        assert_eq!(published.iter().map(|e| e.action.as_str()).collect::<Vec<_>>(), ["screen", "cabin_screenshot"]);
        assert!(read(&mut offset).preview_events.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
