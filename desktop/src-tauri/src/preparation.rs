//! First-run preparation. The UI never supplies a command, path, URL or credential.
use cabin_core::CabinManager;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

const IMAGE: &str = "ghcr.io/cirruslabs/macos-sequoia-base:latest";
const BREW: &str = "/opt/homebrew/bin/brew";
const CHANGED: &str = "本机环境已变化，请重新检测后再试。";
const LOOKUP: &str = "无法确认镜像大小，尚未开始下载。请检查能否访问 ghcr.io 后重试。";
const ACTIVE: &str = "已有准备任务正在运行。";
const GIB: u64 = 1 << 30;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Engine,
    Image,
}

#[derive(Clone, Serialize)]
pub struct Plan {
    id: u32,
    kind: Kind,
    download: u64,
    expanded: u64,
    free: u64,
    #[serde(skip)]
    tool: PathBuf,
}

struct State {
    next: u32,
    pending: Option<Plan>,
    running: Option<(u32, Arc<AtomicBool>)>,
}
static STATE: Mutex<State> = Mutex::new(State {
    next: 0,
    pending: None,
    running: None,
});

fn request(url: &str, token: Option<&str>) -> Result<serde_json::Value, String> {
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "-q",
        "-fsS",
        "--proto",
        "=https",
        "--max-time",
        "12",
        "--max-filesize",
        "1048576",
    ]);
    if token.is_some() {
        cmd.args([
            "-H",
            "Accept: application/vnd.oci.image.manifest.v1+json",
            "-H",
            "@-",
        ])
        .stdin(Stdio::piped());
    }
    let mut child = cmd
        .arg(url)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| LOOKUP)?;
    if let Some(mut input) = child.stdin.take() {
        // Anonymous pull token stays out of argv, logs, the webview and disk.
        let _ = writeln!(input, "Authorization: Bearer {}", token.unwrap_or_default());
    }
    let out = child.wait_with_output().map_err(|_| LOOKUP)?;
    if !out.status.success() {
        return Err(LOOKUP.into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| LOOKUP.into())
}

fn image_size() -> Result<(u64, u64), String> {
    let auth = request(
        "https://ghcr.io/token?service=ghcr.io&scope=repository:cirruslabs/macos-sequoia-base:pull",
        None,
    )?;
    let token = auth["token"]
        .as_str()
        .filter(|t| !t.is_empty() && !t.contains(['\r', '\n']))
        .ok_or(LOOKUP)?;
    let manifest = request(
        "https://ghcr.io/v2/cirruslabs/macos-sequoia-base/manifests/latest",
        Some(token),
    )?;
    let download = manifest["layers"]
        .as_array()
        .and_then(|layers| {
            layers
                .iter()
                .try_fold(0u64, |sum, layer| sum.checked_add(layer["size"].as_u64()?))
        })
        .ok_or(LOOKUP)?;
    let expanded = manifest["annotations"]["org.cirruslabs.tart.uncompressed-disk-size"]
        .as_str()
        .and_then(|n| n.parse::<u64>().ok())
        .ok_or(LOOKUP)?;
    if download == 0 || expanded == 0 {
        return Err(LOOKUP.into());
    }
    Ok((download, expanded))
}

fn check(kind: Kind) -> Result<(PathBuf, u64), String> {
    let mgr = CabinManager::open_for_inspection().map_err(|e| e.to_string())?;
    let report = mgr.doctor().map_err(|e| e.to_string())?;
    if report.host_arch != "aarch64" || report.registered_cabins != 0 {
        return Err(CHANGED.into());
    }
    match kind {
        Kind::Engine => {
            if !report.tart_version.is_empty() || mgr.config.tart_bin.is_some() {
                return Err(CHANGED.into());
            }
            if !Path::new(BREW).is_file() {
                return Err("未找到 Homebrew。请先从 tart.run 手动安装 Tart，再重新检测。".into());
            }
            Ok((BREW.into(), report.disk_free_gb))
        }
        Kind::Image => {
            if !report.inventory_available
                || !report.available_bases.is_empty()
                || !report.running_vms.is_empty()
                || !report
                    .checks
                    .iter()
                    .any(|c| c.id == "ssh_key" && c.status == "ok")
                || report
                    .checks
                    .iter()
                    .any(|c| c.id != "base_images" && c.status == "error")
            {
                return Err(CHANGED.into());
            }
            let storage = std::env::var_os("TART_HOME")
                .map(PathBuf::from)
                .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".tart")))
                .ok_or(CHANGED)?;
            let free = cabin_core::config::detect_disk_free_gb(&storage)
                .ok_or("无法确认镜像目录可用空间，请检查存储位置。")?;
            Ok((mgr.tart.bin_path().to_owned(), free))
        }
    }
}

fn space(free: u64, expanded: u64) -> Result<(), String> {
    let required = expanded.div_ceil(GIB) + 10;
    if free < required {
        return Err(format!("镜像所在磁盘可用 {free} GiB，需要至少 {required} GiB（含 10 GiB 余量）。请先释放空间。"));
    }
    Ok(())
}

pub fn plan(kind: Kind) -> Result<Plan, String> {
    let (tool, free) = check(kind)?;
    let (download, expanded) = if kind == Kind::Image {
        image_size()?
    } else {
        (0, 0)
    };
    if kind == Kind::Image {
        space(free, expanded)?;
    }
    let mut state = STATE.lock().map_err(|_| CHANGED)?;
    if state.running.is_some() {
        return Err(ACTIVE.into());
    }
    state.next = state.next.wrapping_add(1);
    let plan = Plan {
        id: state.next,
        kind,
        download,
        expanded,
        free,
        tool,
    };
    state.pending = Some(plan.clone());
    Ok(plan)
}

pub fn cancel(id: u32) -> Result<(), String> {
    let mut state = STATE.lock().map_err(|_| CHANGED)?;
    // Cancellation can race the blocking worker before it claims the plan.
    if state.pending.as_ref().is_some_and(|plan| plan.id == id) {
        state.pending = None;
    }
    if let Some((active, cancel)) = &state.running {
        if *active == id {
            cancel.store(true, Ordering::Release);
        }
    }
    Ok(())
}

pub fn stop_before_exit() {
    for _ in 0..40 {
        let Ok(state) = STATE.lock() else {
            return;
        };
        let Some((_, cancel)) = state.running.as_ref() else {
            return;
        };
        cancel.store(true, Ordering::Release);
        drop(state);
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn run(id: u32, progress: tauri::ipc::Channel<u8>) -> Result<bool, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    let plan = {
        let mut state = STATE.lock().map_err(|_| CHANGED)?;
        if state.running.is_some() {
            return Err(ACTIVE.into());
        }
        if state.pending.as_ref().map(|p| p.id) != Some(id) {
            return Err(CHANGED.into());
        }
        let plan = state.pending.take().ok_or(CHANGED)?;
        state.running = Some((id, cancel.clone()));
        plan
    };
    let result = execute(plan, &cancel, progress);
    STATE.lock().map_err(|_| CHANGED)?.running = None;
    result
}

fn execute(
    plan: Plan,
    cancel: &AtomicBool,
    progress: tauri::ipc::Channel<u8>,
) -> Result<bool, String> {
    let (tool, free) = check(plan.kind)?;
    if tool != plan.tool {
        return Err(CHANGED.into());
    }
    let mut command = Command::new(tool);
    let failed = match plan.kind {
        Kind::Image => {
            space(free, plan.expanded)?;
            command
                .args(["pull", IMAGE])
                .env("TART_NO_AUTO_PRUNE", "1")
                .env("NSUnbufferedIO", "YES");
            "下载未完成。请检查网络和磁盘空间后重试，或复制命令在终端查看详情。"
        }
        Kind::Engine => {
            command
                .args(["install", "cirruslabs/cli/tart"])
                .env("NONINTERACTIVE", "1")
                .env("HOMEBREW_NO_AUTO_UPDATE", "1")
                .env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
                .env("HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK", "1")
                .env("HOMEBREW_NO_ANALYTICS", "1");
            "安装未完成。请在终端运行下方命令，按提示处理后重新检测。"
        }
    };
    if cancel.load(Ordering::Acquire) {
        return Ok(false);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|_| failed)?;
    if let Some(output) = child.stdout.take() {
        std::thread::spawn(move || {
            // Only Tart's bare progress samples cross IPC, never raw process output.
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Some(n) = line
                    .trim()
                    .strip_suffix('%')
                    .and_then(|s| s.parse::<u8>().ok())
                    .filter(|n| *n <= 100)
                {
                    let _ = progress.send(n);
                }
            }
        });
    }
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|_| failed)? {
            if !status.success() {
                return Err(failed.into());
            }
            break;
        }
        if cancel.load(Ordering::Acquire) || start.elapsed() > Duration::from_secs(7200) {
            // The group belongs only to our unreaped child. Never signal an existing VM.
            let group = -(child.id() as i32);
            unsafe {
                libc::kill(group, libc::SIGINT);
            }
            // A launcher can exit before its workers. Leave it unreaped until
            // the last signal so this process group ID cannot be recycled.
            std::thread::sleep(Duration::from_secs(2));
            unsafe {
                libc::kill(group, libc::SIGKILL);
            }
            let _ = child.wait();
            return if cancel.load(Ordering::Acquire) {
                Ok(false)
            } else {
                Err("准备超过两小时，已停止，请检查后重试。".into())
            };
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let report = CabinManager::open_for_inspection()
        .and_then(|m| m.doctor())
        .map_err(|_| CHANGED)?;
    match plan.kind {
        Kind::Image if !report.available_bases.iter().any(|b| b == IMAGE) => {
            Err("下载程序已退出，但尚未检测到目标镜像。请重新检测。".into())
        }
        Kind::Engine if !report.inventory_available => {
            Err("安装程序已退出，仍无法读取镜像列表。请重新检测。".into())
        }
        _ => Ok(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_headroom() {
        assert!(space(56, 50_000_000_000).is_err());
        assert!(space(57, 50_000_000_000).is_ok());
        assert!(space(60, 50 * GIB).is_ok());
        assert!(space(60, 50 * GIB + 1).is_err());
    }
}
