mod vnc_proxy;

use base64::Engine;
use cabin_core::{
    bootstrap_host_env as core_bootstrap_host_env, configure_mcp_client as core_configure_mcp_client,
    detect_mcp_clients as core_detect_mcp_clients,
    detect_skill_targets as core_detect_skill_targets, embedded_skill_markdown,
    install_cabin_skill as core_install_cabin_skill, resolve_cabin_bin, test_mcp_stdio,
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

#[derive(Debug, Clone, Serialize)]
struct StateChangePayload {
    /// 触发来源：registry / events / runtime
    reason: String,
    latest_event: Option<CabinEvent>,
}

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
        let mgr = open_manager()?;
        let doctor = mgr.doctor().map_err(|e| e.to_string())?;
        let cabins = mgr.list().map_err(|e| e.to_string())?;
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
async fn start_cabin(
    name: String,
    auto_switch: bool,
    allow_proxy_risk: Option<bool>,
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
        let res = mgr.start_with_guard(&name, auto_switch, 90, guard);
        mgr.record_activity(
            "desktop",
            "start",
            Some(&name),
            res.is_ok(),
            t0.elapsed().as_millis() as u64,
            match &res {
                Ok(_) if allow_risk => "确认代理风险后静默启动并就绪".into(),
                Ok(_) => "静默启动并就绪".into(),
                Err(e) => e.to_string(),
            },
        );
        res.map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn stop_cabin(name: String) -> Result<CabinStatus, String> {
    run_blocking(move || {
        let mgr = open_manager()?;
        let t0 = Instant::now();
        let res = mgr.stop(&name);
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
async fn test_mcp_server() -> Result<McpProbeResult, String> {
    run_blocking(|| Ok(test_mcp_stdio())).await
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
        let status = mgr.status(&name).map_err(|e| e.to_string())?;
        let Some(ip) = status.ip else {
            return Err("计算舱尚未运行，无法连接 SSH 终端".into());
        };
        let reg = cabin_core::Registry::load(&mgr.paths).map_err(|e| e.to_string())?;
        let rec = reg
            .cabins
            .get(&name)
            .ok_or_else(|| format!("未找到计算舱: {name}"))?;
        let mut ssh_cmd = String::from("ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null");
        if let Some(k) = &rec.ssh_key {
            ssh_cmd.push_str(&format!(" -i '{}'", k.replace('\'', "'\\''")));
        }
        ssh_cmd.push_str(&format!(" {}@{}", rec.ssh_user, ip));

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
        mgr.record_activity(
            "desktop",
            "exec",
            Some(&name),
            res.as_ref().map(|o| o.exit_code == 0).unwrap_or(false),
            elapsed,
            match &res {
                Ok(o) => format!("$ {command} (exit={})", o.exit_code),
                Err(e) => e.to_string(),
            },
        );
        let out = res.map_err(|e| e.to_string())?;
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

/// 仅从末尾读取最后 8KB 解析最新一条审计事件（供 MCP/CLI 变更推送）
fn read_last_event(path: &Path) -> Option<CabinEvent> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(8192);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = String::new();
    file.read_to_string(&mut buf).ok()?;
    for line in buf.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(ev) = serde_json::from_str::<CabinEvent>(trimmed) {
            return Some(ev);
        }
    }
    None
}

fn runtime_state_signature() -> Option<String> {
    let mgr = CabinManager::open().ok()?;
    let cabins = mgr.list().ok()?;
    let mut parts: Vec<String> = cabins
        .into_iter()
        .map(|c| {
            format!(
                "{}:{}:{}:{}",
                c.name,
                c.running,
                c.ip.unwrap_or_default(),
                c.snapshots.len()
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
        let ev_path = paths.events_log();

        let mut last_reg = file_fingerprint(&reg_path);
        let mut last_ev = file_fingerprint(&ev_path);
        let mut last_runtime: Option<String> = None;
        let mut ticks: u32 = 0;

        loop {
            tokio::time::sleep(Duration::from_millis(350)).await;
            ticks = ticks.wrapping_add(1);

            let cur_reg = file_fingerprint(&reg_path);
            let cur_ev = file_fingerprint(&ev_path);

            let reg_changed = cur_reg != last_reg;
            let ev_changed = cur_ev != last_ev;

            if reg_changed || ev_changed {
                last_reg = cur_reg;
                last_ev = cur_ev;
                let latest_event = if ev_changed {
                    read_last_event(&ev_path)
                } else {
                    None
                };
                let reason = if ev_changed { "events" } else { "registry" }.to_string();
                let _ = app.emit(
                    "cabin:state-changed",
                    StateChangePayload {
                        reason,
                        latest_event,
                    },
                );
                // 事件变化后顺手刷新运行态基线，避免下轮兜底重复触发
                if let Ok(sig) = tauri::async_runtime::spawn_blocking(runtime_state_signature).await
                {
                    last_runtime = sig;
                }
                continue;
            }

            // 每 ~4.2 秒低频兜底一次真实运行态（兜住直接 tart 命令行或进程意外退出的变更）
            if ticks.is_multiple_of(12) {
                if let Ok(Some(sig)) =
                    tauri::async_runtime::spawn_blocking(runtime_state_signature).await
                {
                    if let Some(prev) = &last_runtime {
                        if *prev != sig {
                            let _ = app.emit(
                                "cabin:state-changed",
                                StateChangePayload {
                                    reason: "runtime".into(),
                                    latest_event: None,
                                },
                            );
                        }
                    }
                    last_runtime = Some(sig);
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
                    if let Ok(cabins) = mgr.list() {
                        for c in cabins.into_iter().filter(|c| c.running) {
                            if let Ok(state) = mgr.network_state(&c.name) {
                                if !state.online {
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
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_overview,
            create_cabin,
            check_start_proxy_risk,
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
            get_cabin_network,
            heal_cabin_network,
            list_cabin_events,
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

    if let Err(e) = builder.run(tauri::generate_context!()) {
        eprintln!("Cabin desktop exited with error: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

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

        let last = read_last_event(&log).expect("should read latest event");
        assert_eq!(last.caller, "mcp");
        assert_eq!(last.action, "cabin_exec");
        assert_eq!(last.cabin.as_deref(), Some("alpha"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
