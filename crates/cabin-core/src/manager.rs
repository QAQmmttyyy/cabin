use crate::config::{
    blueprints_with_key, cabin_vm_name, detect_disk_free_gb, detect_host_memory_gb,
    now_unix, snapshot_vm_name, validate_name, BlueprintSpec, CabinPaths, CabinRecord,
    GlobalConfig, Registry, SnapshotRecord,
};
use crate::error::{CabinError, Result};
use crate::events::{list_events as read_events, record_event, CabinEvent, EventWriter};
use crate::net::{
    ensure_guest_network, probe_network_state, stop_proxy_tunnel, sync_guest_network,
    NetSyncReport, NetworkState,
};
use crate::proxy_guard::{
    clear_proxy_baseline, evaluate_pre_start, format_blocked_message, inspect_host_proxy,
    load_proxy_baseline, save_proxy_baseline, startup_proxy, verify_continuity, HostProxyBaseline,
    HostProxySnapshot, PreStartAssessment, ProxyRiskLevel, StartProxyGuardOptions,
};
use crate::ssh::{close_control_master, shell_quote, ExecOutput, SshTarget};
use crate::tart::{StartOptions, TartDriver, TartListItem};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
enum Capture { Cli, Export, Mcp, Desktop }

const PREVIEW_PUBLICATION: &str = "user.cabin.publication";

fn publication_tag(key: &str, order: u64, bytes: &[u8]) -> String {
    use base64::Engine;
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(bytes));
    format!("{key}{order}:{hash}")
}

fn publication_key(generation: &str, meta: &std::fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{generation}:{}:{}:", meta.dev(), meta.ino())
}

// Every publication is a fresh inode. Read the identity from the same open
// file as the pixels, never by looking the name up a second time.
pub fn preview_id(meta: &std::fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{}:{}:{}:{}:{}:{}:{}", meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec(),
        meta.mtime(), meta.mtime_nsec(), meta.len())
}

pub type ProxyInspector = Arc<dyn Fn() -> HostProxySnapshot + Send + Sync>;

#[derive(Debug, Clone)]
pub struct CreateCabinRequest {
    pub name: String,
    pub blueprint: String,
    pub base_image: Option<String>,
    pub cpu: Option<u32>,
    pub memory_mb: Option<u32>,
    pub ssh_user: Option<String>,
    pub ssh_key: Option<String>,
    pub project: Option<String>,
    pub mounts: Vec<String>,
    pub isolate_audio: bool,
    pub isolate_clipboard: bool,
}

#[derive(serde::Deserialize)]
pub struct SwitchFrom {
    pub name: String,
    pub instance: String,
    pub pid: i32,
}

struct DesktopLaunch<'a> {
    instance: &'a str,
    restart: Option<i32>,
    switch_from: Option<SwitchFrom>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CabinStatus {
    pub name: String,
    pub vm_name: String,
    pub blueprint: String,
    pub base_image: String,
    pub project: Option<String>,
    pub state: String,
    pub running: bool,
    pub cpu: u32,
    pub memory_mb: u32,
    pub disk_size_gb: String,
    pub disk_quota_gb: u64,
    pub ssh_user: String,
    pub ip: Option<String>,
    pub vnc_url: Option<String>,
    pub isolate_audio: bool,
    pub isolate_clipboard: bool,
    pub running_mode: Option<crate::LaunchMode>,
    pub running_pid: Option<i32>,
    /// Current process can open/close a window without stopping the VM.
    pub detachable: bool,
    /// Next start uses the independent window runtime (not the current process).
    pub window_runtime: bool,
    pub desktop_mode: Option<crate::LaunchMode>,
    pub instance_key: String,
    pub snapshots: Vec<SnapshotRecord>,
    pub artifacts_dir: String,
    pub preview_path: Option<String>,
    pub preview_id: Option<String>,
    pub preview_isolated: bool,
    pub preview_unreadable: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnvCheck {
    pub id: String,
    pub label: String,
    /// "ok" | "warn" | "error"
    pub status: String,
    pub detail: String,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GuestHealth {
    pub name: String,
    pub macos_version: String,
    pub checks: Vec<EnvCheck>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DoctorReport {
    pub cabin_home: String,
    pub host_arch: String,
    pub host_memory_gb: u64,
    pub disk_free_gb: u64,
    pub tart_bin: String,
    pub tart_version: String,
    pub max_active_cabins: usize,
    pub inventory_available: bool,
    pub running_vms: Vec<String>,
    pub available_bases: Vec<String>,
    pub registered_cabins: usize,
    pub checks: Vec<EnvCheck>,
}

pub struct CabinManager {
    pub paths: CabinPaths,
    pub config: GlobalConfig,
    pub tart: TartDriver,
    proxy_inspector: ProxyInspector,
}

impl CabinManager {
    pub fn open() -> Result<Self> {
        let paths = CabinPaths::resolve()?;
        Self::open_with_paths(paths)
    }

    pub fn open_with_paths(paths: CabinPaths) -> Result<Self> {
        Self::open_inner(paths, false)
    }

    pub fn open_for_inspection() -> Result<Self> {
        Self::open_inner(CabinPaths::resolve()?, true)
    }

    fn open_inner(paths: CabinPaths, inspect: bool) -> Result<Self> {
        paths.ensure_dirs()?;
        let config = GlobalConfig::load(&paths)?;
        let tart = if inspect {
            TartDriver::discover(config.tart_bin.as_deref())
        } else {
            TartDriver::resolve(config.tart_bin.as_deref())?
        };
        Ok(Self {
            paths,
            config,
            tart,
            proxy_inspector: Arc::new(inspect_host_proxy),
        })
    }

    pub fn with_proxy_inspector(mut self, inspector: ProxyInspector) -> Self {
        self.proxy_inspector = inspector;
        self
    }

    fn inspect_proxy(&self) -> HostProxySnapshot {
        (self.proxy_inspector)()
    }

    pub fn blueprints(&self) -> Vec<BlueprintSpec> {
        blueprints_with_key(self.config.effective_ssh_key(&self.paths))
    }

    pub fn doctor(&self) -> Result<DoctorReport> {
        self.inspect_host().map(|(report, _)| report)
    }

    pub fn desktop_report(&self) -> Result<(DoctorReport, Vec<CabinStatus>)> {
        let (report, inventory) = self.inspect_host()?;
        // Unknown VM state is not a stopped VM. Never expose lifecycle actions on it.
        let cabins = match inventory {
            Some(vms) => Registry::load(&self.paths)?.cabins.values()
                .map(|rec| self.build_status(rec, Some(&vms), false)).collect(),
            None => Vec::new(),
        };
        Ok((report, cabins))
    }

    fn inspect_host(&self) -> Result<(DoctorReport, Option<Vec<TartListItem>>)> {
        let version = self.tart.version();
        let inventory = version.as_ref().ok().and_then(|_| self.tart.list().ok());
        let vms = inventory.as_deref().unwrap_or_default();
        let reg = Registry::load(&self.paths)?;
        let running_vms: Vec<String> = vms
            .iter()
            .filter(|v| v.running)
            .map(|v| v.name.clone())
            .collect();
        let available_bases: Vec<String> = vms
            .iter()
            .filter(|v| !v.name.starts_with("cabin-") && !v.name.contains("@sha256:"))
            .map(|v| v.name.clone())
            .collect();

        let host_arch = std::env::consts::ARCH.to_string();
        let host_memory_gb = detect_host_memory_gb().unwrap_or(0);
        let disk_free_gb = detect_disk_free_gb(&self.paths.root).unwrap_or(0);
        let tart_ok = version.is_ok();
        let tart_version = version.unwrap_or_default();
        let tart_bin = self.tart.bin_path().to_string_lossy().to_string();

        let mut checks = Vec::new();

        checks.push(EnvCheck {
            id: "arch".into(),
            label: "Apple Silicon 虚拟化".into(),
            status: if host_arch == "aarch64" { "ok" } else { "error" }.into(),
            detail: format!("架构 {host_arch} · 宿主机内存 {host_memory_gb} GB"),
            hint: if host_arch == "aarch64" {
                None
            } else {
                Some("macOS 原生 Virtualization.framework 仅支持 Apple Silicon (M 系列芯片)".into())
            },
        });

        checks.push(EnvCheck {
            id: "tart".into(),
            label: "运行环境（Tart）".into(),
            status: if tart_ok { "ok" } else { "error" }.into(),
            detail: if tart_ok { format!("v{tart_version} ({tart_bin})") } else { "未找到可用的 Tart".into() },
            hint: if tart_ok { None } else if self.config.tart_bin.is_some() {
                Some(format!("请检查已配置的运行程序：{tart_bin}"))
            } else {
                Some("brew install cirruslabs/cli/tart".into())
            },
        });

        let ssh_ok = command_ok("ssh", &["-V"]);
        let scp_ok = which_exists("scp");
        checks.push(EnvCheck {
            id: "ssh_scp".into(),
            label: "SSH / SCP 通信通道".into(),
            status: if ssh_ok && scp_ok { "ok" } else { "error" }.into(),
            detail: if ssh_ok && scp_ok {
                "系统 ssh 与 scp 均可用".into()
            } else {
                "缺少 ssh 或 scp 命令".into()
            },
            hint: if ssh_ok && scp_ok {
                None
            } else {
                Some("请安装 Xcode Command Line Tools (`xcode-select --install`)".into())
            },
        });

        let key = self.config.effective_ssh_key(&self.paths);
        let key_path = key.as_deref();
        let key_exists = key_path.is_some_and(|p| Path::new(p).is_file());
        checks.push(EnvCheck {
            id: "ssh_key".into(),
            label: "新计算舱的本机连接密钥".into(),
            status: if key_exists { "ok" } else { "warn" }.into(),
            detail: match key_path {
                Some(p) if key_exists => p.to_string(),
                Some(p) => format!("配置的私钥不存在: {p}"),
                None => "尚未准备专用密钥".into(),
            },
            hint: if key_exists { None } else if key_path.is_some() {
                Some("请检查配置中的默认密钥路径，原有计算舱的设置不受影响。".into())
            } else {
                Some("运行 cabin setup 准备本机密钥，再将公钥授权给系统镜像中的登录账号。".into())
            },
        });

        let screen_sharing_app =
            Path::new("/System/Applications/Utilities/Screen Sharing.app").exists()
                || Path::new("/System/Library/CoreServices/Applications/Screen Sharing.app")
                    .exists();
        checks.push(EnvCheck {
            id: "screen_sharing".into(),
            label: "原生屏幕共享（人工接管）".into(),
            status: if screen_sharing_app { "ok" } else { "warn" }.into(),
            detail: if screen_sharing_app {
                "macOS Screen Sharing.app 就绪（支持 vnc:// 一键接管）".into()
            } else {
                "未检测到系统 Screen Sharing.app".into()
            },
            hint: None,
        });

        checks.push(EnvCheck {
            id: "base_images".into(),
            label: "本地系统镜像".into(),
            status: if !tart_ok { "warn" } else if available_bases.is_empty() { "error" } else { "ok" }.into(),
            detail: if !tart_ok {
                "待运行环境就绪后检查".into()
            } else if inventory.is_none() {
                "无法读取本地镜像和计算舱状态，请重新检测".into()
            } else if available_bases.is_empty() {
                "尚未准备 macOS 系统镜像".into()
            } else {
                format!("已找到 {} 个本地镜像，登录权限需单独验证", available_bases.len())
            },
            hint: (inventory.is_some() && available_bases.is_empty())
                .then(|| "tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest".into()),
        });

        checks.push(EnvCheck {
            id: "disk_space".into(),
            label: "宿主机可用磁盘空间".into(),
            status: if disk_free_gb >= 20 {
                "ok"
            } else if disk_free_gb >= 10 {
                "warn"
            } else {
                "error"
            }
            .into(),
            detail: format!("剩余 {disk_free_gb} GB"),
            hint: if disk_free_gb < 20 {
                Some("建议保持至少 20 GB 空闲空间以保障快照与构建流畅".into())
            } else {
                None
            },
        });

        let cli_installed = std::env::var("HOME")
            .ok()
            .map(|h| PathBuf::from(h).join(".local/bin/cabin").exists())
            .unwrap_or(false)
            || which_exists("cabin");
        checks.push(EnvCheck {
            id: "cabin_cli".into(),
            label: "CLI 与 MCP 服务入口".into(),
            status: if cli_installed { "ok" } else { "warn" }.into(),
            detail: if cli_installed {
                "已安装，支持标准 MCP 协议接入任意 Agent".into()
            } else {
                "未在 PATH / ~/.local/bin 中找到 cabin 命令".into()
            },
            hint: if cli_installed {
                None
            } else {
                Some("请将 cabin 可执行文件安装至 ~/.local/bin/cabin".into())
            },
        });

        let proxy_snap = startup_proxy(|| self.inspect_proxy(), None);
        let proxy_eval = evaluate_pre_start(&proxy_snap, false, StartProxyGuardOptions::default());
        let (proxy_status, proxy_detail, proxy_hint) = match (proxy_eval.risk, proxy_snap.proxy.as_ref()) {
            (ProxyRiskLevel::None, _) => (
                "ok".to_string(),
                "未检测到代理配置".to_string(),
                None,
            ),
            (ProxyRiskLevel::Low, Some(pr)) => (
                "ok".to_string(),
                format!("代理 {}:{} 可达", pr.host, pr.port),
                None,
            ),
            (_, Some(pr)) => (
                "warn".to_string(),
                format!("暂时无法连接代理 {}:{}", pr.host, pr.port),
                proxy_eval.hint,
            ),
            _ => (
                "ok".to_string(),
                "宿主机代理状态正常".to_string(),
                None,
            ),
        };
        checks.push(EnvCheck {
            id: "host_proxy".into(),
            label: "宿主机代理保护".into(),
            status: proxy_status,
            detail: proxy_detail,
            hint: proxy_hint,
        });

        Ok((DoctorReport {
            cabin_home: self.paths.root.to_string_lossy().to_string(),
            host_arch,
            host_memory_gb,
            disk_free_gb,
            tart_bin,
            tart_version,
            max_active_cabins: self.config.max_active_cabins,
            inventory_available: inventory.is_some(),
            running_vms,
            available_bases,
            registered_cabins: reg.cabins.len(),
            checks,
        }, inventory))
    }

    /// 一次性体检运行中计算舱内部的全部依赖环境（VNC/Git/Node/Rust/Pi/BlackHole）
    /// 只读体检不被宿主机代理基线硬阻断；若基线漂移/中断，将在体检结果中以 warn 项如实呈现并给出脱困提示。
    pub fn probe_guest(&self, name: &str) -> Result<GuestHealth> {
        let proxy_guard_check = self.diagnose_proxy_guard_check(name);
        let target = self.ssh_target(name, false)?;
        let script = r#"
echo "OS=$(sw_vers -productVersion 2>/dev/null || echo unknown)"
nc -z -w 1 127.0.0.1 5900 >/dev/null 2>&1 && echo "VNC=ok" || echo "VNC=missing"
command -v git >/dev/null 2>&1 && echo "GIT=$(git --version | awk '{print $3}')" || echo "GIT=missing"
command -v node >/dev/null 2>&1 && echo "NODE=$(node -v)" || echo "NODE=missing"
command -v rustc >/dev/null 2>&1 && echo "RUST=$(rustc --version | awk '{print $2}')" || echo "RUST=missing"
command -v pi >/dev/null 2>&1 && echo "PI=$(pi --version 2>/dev/null | head -n 1)" || echo "PI=missing"
command -v SwitchAudioSource >/dev/null 2>&1 && echo "AUDIO_CTL=ok" || echo "AUDIO_CTL=missing"
(SwitchAudioSource -a 2>/dev/null | grep -qi "BlackHole") && echo "BLACKHOLE=ok" || echo "BLACKHOLE=missing"
"#;
        let out = target.exec(script)?;
        if out.exit_code == 255 {
            return Err(CabinError::InvalidArgument("未建立 SSH 连接，无法检查舱内环境。请检查远程登录和公钥授权。".into()));
        }
        let mut kv = std::collections::BTreeMap::<String, String>::new();
        for line in out.stdout.lines() {
            if let Some((k, v)) = line.split_once('=') {
                kv.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
        let get = |k: &str| kv.get(k).cloned().unwrap_or_else(|| "missing".into());
        let macos_version = get("OS");

        let mk_check = |id: &str, label: &str, val: String, required: bool, hint: &str| {
            let ok = val != "missing" && !val.is_empty();
            EnvCheck {
                id: id.into(),
                label: label.into(),
                status: if ok {
                    "ok"
                } else if required {
                    "error"
                } else {
                    "warn"
                }
                .into(),
                detail: if ok {
                    if val == "ok" {
                        "已就绪".into()
                    } else {
                        val
                    }
                } else {
                    "未安装".into()
                },
                hint: if ok { None } else { Some(hint.into()) },
            }
        };

        let network = probe_network_state(name, &target);
        let mut checks = vec![
            EnvCheck {
                id: "outer_net".into(), label: "外网连通性".into(),
                status: if network.online { "ok" } else { "warn" }.into(),
                detail: network.summary,
                hint: (network.mode == "tunnel_missing").then(|| "请尝试重新连接舱内代理。".into()),
            },
            mk_check(
                "vnc",
                "屏幕共享 (VNC 5900)",
                get("VNC"),
                true,
                "在舱内系统设置开启「屏幕共享」后即可支持一键桌面接管",
            ),
            mk_check("git", "Git", get("GIT"), false, "xcode-select --install"),
            mk_check(
                "node",
                "Node.js",
                get("NODE"),
                false,
                "brew install node",
            ),
            mk_check(
                "rust",
                "Rust 工具链",
                get("RUST"),
                false,
                "curl https://sh.rustup.rs -sSf | sh",
            ),
            mk_check(
                "pi",
                "舱内 Agent (pi)",
                get("PI"),
                false,
                "npm i -g @earendil-works/pi-coding-agent",
            ),
            mk_check(
                "blackhole",
                "BlackHole 2ch 虚拟声卡",
                get("BLACKHOLE"),
                false,
                "brew install blackhole-2ch switchaudio-osx",
            ),
            mk_check(
                "audio_ctl",
                "SwitchAudioSource",
                get("AUDIO_CTL"),
                false,
                "brew install switchaudio-osx",
            ),
        ];

        if let Some(pg_check) = proxy_guard_check {
            checks.push(pg_check);
        }

        Ok(GuestHealth {
            name: name.to_string(),
            macos_version,
            checks,
        })
    }

    fn diagnose_proxy_guard_check(&self, name: &str) -> Option<EnvCheck> {
        let baseline = load_proxy_baseline(&self.paths, name).ok().flatten()?;
        if !baseline.had_active_proxy {
            return None;
        }
        let current = self.inspect_proxy();
        match verify_continuity(&baseline, &current, "check") {
            Ok(()) => {
                let endpoint = baseline
                    .proxy
                    .as_ref()
                    .map(|p| format!("{}:{}", p.host, p.port))
                    .unwrap_or_else(|| "未知".into());
                Some(EnvCheck {
                    id: "host_proxy_guard".into(),
                    label: "宿主机代理基线".into(),
                    status: "ok".into(),
                    detail: format!("原基线 {endpoint} 持续可达"),
                    hint: None,
                })
            }
            Err(interrupted) => {
                let endpoint = format!(
                    "{}:{}",
                    interrupted.expected_proxy.host, interrupted.expected_proxy.port
                );
                Some(EnvCheck {
                    id: "host_proxy_guard".into(),
                    label: "宿主机代理基线".into(),
                    status: "warn".into(),
                    detail: format!("原基线 {} 已变化（{}）", endpoint, interrupted.reasons.join("；")),
                    hint: Some(format!(
                        "若为意外中断请恢复宿主机代理；若为主动切换/关闭代理，执行 `cabin proxy-check --refresh-cabin {name}` 刷新基线即可恢复 exec/dispatch"
                    )),
                })
            }
        }
    }

    // CLI, desktop and MCP share the preview cache. Do not let an old
    // capture finish writing after deletion or recreation of the same name.
    fn lock_preview(&self, name: &str) -> Result<std::fs::File> {
        validate_name(name)?;
        let file = std::fs::OpenOptions::new().create(true).append(true).open(self.paths.sockets_dir().join(format!("{name}.preview.lock")))?;
        file.try_lock().map_err(|_| CabinError::InvalidArgument(format!("计算舱 {name} 正在截图或更改，请稍后重试")))?;
        Ok(file)
    }

    fn clear_preview(&self, name: &str) -> Result<()> {
        for path in [self.paths.cabin_preview(name), self.paths.cabin_thumb(name),
            self.paths.previews_dir().join(format!("{name}.png")),
            self.paths.previews_dir().join(format!("{name}.jpg"))] {
            // Older builds could create a directory in place of a preview.
            // Keep its contents, but move it out of the managed filename.
            if path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
                let backup = path.with_file_name(format!(".{name}-{suffix}.unmanaged"));
                std::fs::rename(path, backup)?;
                continue;
            }
            match std::fs::remove_file(path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        Ok(())
    }

    fn export_path(&self, dest: &Path) -> Result<PathBuf> {
        use std::os::unix::fs::MetadataExt;
        // Resolve symlinks, including dangling ones, without mkdir. Missing
        // suffixes are prospective filenames, never permission to create them.
        fn resolve(path: &Path, depth: usize) -> std::io::Result<PathBuf> {
            if depth > 64 { return Err(std::io::Error::other("路径或链接层级过深")); }
            match path.canonicalize() {
                Ok(p) => Ok(p),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    let Some(parent) = path.parent() else { return Err(e) };
                    if path.is_symlink() {
                        return resolve(&parent.join(path.read_link()?), depth + 1);
                    }
                    let Some(name) = path.file_name() else { return Err(e) };
                    Ok(resolve(parent, depth + 1)?.join(name))
                }
                Err(e) => Err(e),
            }
        }
        let denied = || CabinError::InvalidArgument("自定义导出不能覆盖计算舱管理文件或 SSH 身份凭据".into());
        let cwd = std::env::current_dir()?;
        let absolute = cwd.join(dest);
        if absolute.symlink_metadata().is_ok_and(|m| !m.is_file() || m.nlink() > 1) { return Err(denied()); }
        let output = resolve(&absolute, 0)?;
        let mut managed = vec![self.paths.tart_vms()?, self.tart.bin_path().to_owned(), self.paths.root.join("runtime")];
        managed.push(self.paths.root.join("known_hosts"));
        managed.push(self.paths.root.join("id_ed25519"));
        managed.push(self.paths.root.join("id_ed25519.pub"));
        for entry in std::fs::read_dir(&self.paths.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if (name.starts_with("registry.json.") || name.starts_with("config.json.")) && name.ends_with(".tmp") {
                managed.push(entry.path());
            }
        }
        for path in [self.paths.config_file(), self.paths.registry_file()] {
            managed.push(path.with_extension("json.tmp"));
            managed.push(path);
        }
        for parent in [self.paths.logs_dir(), self.paths.sockets_dir(), self.paths.previews_dir()] {
            for entry in std::fs::read_dir(&parent)? {
                let entry = entry?;
                if entry.file_type()?.is_symlink() { managed.push(entry.path()); }
            }
            managed.push(parent);
        }
        let home = std::env::var_os("HOME").map(PathBuf::from);
        if let Some(h) = &home {
            managed.push(h.join(".ssh"));
            managed.extend(crate::config::ssh_identity_candidates(h));
        }
        // Re-read both sources on each validation, including just before
        // rename. A credential may have been added while SSH was in flight.
        let config = GlobalConfig::load(&self.paths)?;
        let registry = Registry::load(&self.paths)?;
        managed.extend(config.tart_bin.as_ref().map(PathBuf::from));
        for key in registry.cabins.values().filter_map(|c| c.ssh_key.as_ref())
            .chain(config.default_ssh_key.iter()).chain(self.config.default_ssh_key.iter()) {
            if key.trim().is_empty() { continue; }
            let path = match (key.strip_prefix("~/"), &home) {
                (Some(tail), Some(h)) => h.join(tail),
                _ => PathBuf::from(key),
            };
            managed.push(path);
        }
        let identity = |path: &Path| path.metadata().ok().map(|m| (m.dev(), m.ino()));
        let ancestors: Vec<_> = output.ancestors().filter_map(identity).collect();
        for path in managed {
            let protected = resolve(&cwd.join(path), 0)?;
            if identity(&protected).is_some_and(|id| ancestors.contains(&id)) ||
                output.ancestors().any(|a| a.as_os_str().eq_ignore_ascii_case(protected.as_os_str())) {
                return Err(denied());
            }
        }
        Ok(output)
    }

    fn capture(&self, name: &str, dest: &Path, source: Capture) -> Result<(Vec<u8>, Option<String>)> {
        if matches!(source, Capture::Export) { self.export_path(dest)?; }
        let started = Instant::now();
        self.capture_once(name, dest, source, started).map_err(|error| {
            let (caller, action) = match source {
                Capture::Cli => ("cli", "screen"),
                Capture::Mcp => ("mcp", "cabin_screenshot"),
                _ => return error,
            };
            match crate::events::try_record_event(&self.paths, caller, action, Some(name), false,
                started.elapsed().as_millis() as u64, error.to_string()) {
                Ok(()) => error,
                Err(e) => CabinError::InvalidArgument(format!("{error}；截图失败审计记录未落盘：{e}")),
            }
        })
    }

    fn capture_once(&self, name: &str, dest: &Path, source: Capture, started: Instant) -> Result<(Vec<u8>, Option<String>)> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let _guard = self.lock_preview(name)?;
        let had_config = matches!(source, Capture::Export) && self.paths.config_file().try_exists()?;
        let thumbnail = matches!(source, Capture::Mcp | Capture::Desktop);
        // No registry mutation: a concurrent snapshot/create/delete of another
        // cabin must not be able to overwrite the identity of this publication.
        if !self.paths.cabin_log(name).try_exists()? {
            // A user may have cleaned logs while Tart was running. Only an
            // explicit request for a running cabin may recreate the anchor.
            self.ssh_target(name, false)?;
            std::fs::File::create_new(self.paths.cabin_log(name))?;
        }
        let generation = self.paths.preview_generation(name)?
            .ok_or_else(|| CabinError::InvalidArgument("无法确认运行舱实例，请检查 Tart 目录和启动日志".into()))?;
        let target = self.ssh_target(name, false)?;
        let bytes = target.capture(thumbnail)?;
        let current = self.ssh_target(name, false)?;
        if current.host != target.host || current.user != target.user || current.key != target.key
            || self.paths.preview_generation(name)?.as_ref() != Some(&generation) {
            return Err(CabinError::InvalidArgument("计算舱实例已变化，已丢弃旧截图".into()));
        }
        let export_path;
        let dest = if matches!(source, Capture::Export) {
            // Recheck after SSH: the directory may have been redirected.
            export_path = self.export_path(dest)?;
            if let Some(parent) = export_path.parent() { std::fs::create_dir_all(parent)?; }
            &export_path
        } else { dest };
        let publication = match source {
            Capture::Cli => Some(("cli", "screen", EventWriter::open(&self.paths)?)),
            Capture::Mcp => Some(("mcp", "cabin_screenshot", EventWriter::open(&self.paths)?)),
            Capture::Export | Capture::Desktop => None,
        };
        let tmp = dest.with_file_name(format!(".{name}-{}-{}.partial", std::process::id(), now_unix()));
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        let mut publish = || -> std::io::Result<()> {
            file.write_all(&bytes)?;
            // Both formats share one writer lock. Publish order and instance
            // identity travel with the pixels in the same atomic rename.
            if !matches!(source, Capture::Export) {
                use xattr::FileExt;
                let last = self.published_preview(name, &generation)?.map_or(0, |p| p.0);
                let next = last.checked_add(1).ok_or_else(|| std::io::Error::other("截图版本溢出"))?;
                let key = publication_key(&generation, &file.metadata()?);
                let tag = publication_tag(&key, next, &bytes);
                file.set_xattr(PREVIEW_PUBLICATION, tag.as_bytes())?;
            }
            if matches!(source, Capture::Export) && ((had_config && !self.paths.config_file().try_exists()?)
                || !self.paths.registry_file().try_exists()?
                || self.export_path(dest).map_err(std::io::Error::other)? != dest) {
                return Err(std::io::Error::other("无法确认当前配置和导出位置，已取消导出"));
            }
            if self.paths.preview_generation(name)?.as_ref() != Some(&generation) {
                return Err(std::io::Error::other("计算舱实例已变化，已丢弃旧截图"));
            }
            std::fs::rename(&tmp, dest)
        };
        if let Err(e) = publish() {
            let _ = std::fs::remove_file(tmp);
            return Err(e.into());
        }
        // Rename is the commit point. A later audit failure must never turn a
        // committed image into a failed capture (or cause a caller to retry).
        let mut warning = None;
        if let Some((caller, action, writer)) = publication {
            let result = file.metadata().and_then(|meta| writer.append(&CabinEvent {
                ts: now_unix(), caller: caller.into(), action: action.into(), cabin: Some(name.into()),
                ok: true, duration_ms: started.elapsed().as_millis() as u64, summary: "手动截屏".into(),
                preview_id: Some(preview_id(&meta)), attempt_id: None,
            }));
            if let Err(e) = result {
                warning = Some(format!("截图已保存，活动日志通知写入失败，无需重新截图：{e}"));
            }
        } else if matches!(source, Capture::Export) {
            self.record_activity("cli", "screen_export", Some(name), true, started.elapsed().as_millis() as u64, "手动导出");
        }
        Ok((bytes, warning))
    }

    pub(crate) fn capture_thumb_bytes(&self, name: &str) -> Result<(Vec<u8>, Option<String>)> {
        self.capture(name, &self.paths.cabin_thumb(name), Capture::Mcp)
    }

    pub fn screen_thumb(&self, name: &str) -> Result<PathBuf> {
        self.capture(name, &self.paths.cabin_thumb(name), Capture::Desktop)?;
        Ok(self.paths.cabin_thumb(name))
    }

    fn published_preview(&self, name: &str, generation: &str) -> std::io::Result<Option<(u64, PathBuf, String)>> {
        let mut latest = None;
        for path in [self.paths.cabin_preview(name), self.paths.cabin_thumb(name)] {
            let meta = match path.symlink_metadata() {
                Ok(meta) if meta.is_file() => meta,
                Ok(_) => continue,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            let Some(tag) = xattr::get(&path, PREVIEW_PUBLICATION)? else { continue };
            let key = publication_key(generation, &meta);
            let Some(order) = std::str::from_utf8(&tag).ok()
                .and_then(|s| s.strip_prefix(&key))
                .and_then(|s| s.split_once(':')?.0.parse::<u64>().ok()) else { continue };
            if latest.as_ref().is_none_or(|(n, _, _)| order > *n) {
                latest = Some((order, path, preview_id(&meta)));
            }
        }
        Ok(latest)
    }

    fn latest_preview(&self, rec: &CabinRecord, verify: bool) -> Result<Option<(PathBuf, String)>> {
        use std::io::Read;
        use xattr::FileExt;
        let Some(generation) = self.paths.preview_generation(&rec.name)? else { return Ok(None) };
        let Some((order, path, id)) = self.published_preview(&rec.name, &generation)? else { return Ok(None) };
        if !verify { return Ok(Some((path, id))); }
        // A legacy --out or a pull can overwrite an inode without removing its
        // attributes. Never fall back to the older format or adopt new pixels.
        let file = std::fs::File::open(&path)?;
        let meta = file.metadata()?;
        let limit = SshTarget::preview_limit(path.extension().is_some_and(|e| e == "jpg")) as u64;
        let invalid = || CabinError::InvalidArgument("预览已变化或超限，请重新读取".into());
        if meta.len() > limit || preview_id(&meta) != id { return Err(invalid()); }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        #[cfg(test)]
        tests::pause_pixel_read(&path);
        (&file).take(limit + 1).read_to_end(&mut bytes)?;
        let key = publication_key(&generation, &meta);
        let expected = publication_tag(&key, order, &bytes);
        if file.get_xattr(PREVIEW_PUBLICATION)?.as_deref() != Some(expected.as_bytes())
            || preview_id(&file.metadata()?) != id { return Err(invalid()); }
        Ok((self.paths.preview_generation(&rec.name)?.as_ref() == Some(&generation)).then_some((path, id)))
    }

    pub fn cached_preview(&self, name: &str) -> Result<Option<(PathBuf, String)>> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg.cabins.get(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        self.latest_preview(rec, true)
    }

    pub fn create(&self, req: CreateCabinRequest) -> Result<CabinStatus> {
        let _guard = self.lock_preview(&req.name)?;
        let (_writer, mut reg) = Registry::for_update(&self.paths)?;
        if reg.cabins.keys().any(|n| n.eq_ignore_ascii_case(&req.name)) {
            return Err(CabinError::AlreadyExists(req.name));
        }

        let bp = self.blueprints().into_iter().find(|b| b.id == req.blueprint).unwrap_or(BlueprintSpec {
            id: req.blueprint.clone(),
            description: "自定义配方".into(),
            default_cpu: 2,
            default_memory_mb: 4096,
            preferred_bases: vec![],
            ssh_user: "admin".into(),
            default_ssh_key: self.config.default_ssh_key.clone(),
        });

        let vms = self.tart.list()?;
        let base_image = resolve_base_image(&vms, req.base_image.as_deref(), &bp.preferred_bases)?;
        let vm_name = cabin_vm_name(&req.name);
        if vms.iter().any(|v| v.name.eq_ignore_ascii_case(&vm_name))
            || reg.cabins.values().flat_map(|c| &c.snapshots).any(|s| s.vm_name.eq_ignore_ascii_case(&vm_name))
        {
            return Err(CabinError::AlreadyExists(req.name));
        }

        let cpu = req.cpu.unwrap_or(bp.default_cpu);
        let memory_mb = req.memory_mb.unwrap_or(bp.default_memory_mb);

        let ssh_key = req.ssh_key.or_else(|| self.config.effective_ssh_key(&self.paths));
        if ssh_key.as_ref().is_some_and(|key| !Path::new(key).is_file()) {
            return Err(CabinError::InvalidArgument("指定的连接密钥不存在，请检查路径后再创建。".into()));
        }
        self.clear_preview(&req.name)?; // Also discard orphaned caches left by older releases.
        self.tart.clone_vm(&base_image, &vm_name)?;
        self.tart.set_resources(&vm_name, cpu, memory_mb)?;
        std::fs::create_dir_all(self.paths.cabin_artifacts(&req.name))?;

        let rec = CabinRecord {
            name: req.name.clone(),
            vm_name,
            blueprint: bp.id,
            base_image,
            cpu,
            memory_mb,
            ssh_user: req.ssh_user.unwrap_or(bp.ssh_user),
            ssh_key,
            vnc_password: "admin".into(),
            isolate_audio: req.isolate_audio,
            isolate_clipboard: req.isolate_clipboard,
            desktop_mode: None,
            mounts: req.mounts,
            project: req.project,
            created_at: now_unix(),
            last_started_at: None,
            daemon_pid: None,
            snapshots: vec![],
        };

        reg.cabins.insert(req.name.clone(), rec);
        reg.save(&self.paths)?;
        self.lifecycle_status(&req.name)
    }

    pub fn list(&self) -> Result<Vec<CabinStatus>> {
        self.list_cabins(true)
    }

    /// Desktop lifecycle polling needs only the candidate metadata. The
    /// separate cached_preview command verifies pixels before display.
    pub fn desktop_overview(&self) -> Result<Vec<CabinStatus>> {
        self.list_cabins(false)
    }

    fn list_cabins(&self, verify: bool) -> Result<Vec<CabinStatus>> {
        let reg = Registry::load(&self.paths)?;
        let vms = self.tart.list()?;
        let mut out = Vec::with_capacity(reg.cabins.len());
        for rec in reg.cabins.values() {
            out.push(self.build_status(rec, Some(&vms), verify));
        }
        Ok(out)
    }

    pub fn status(&self, name: &str) -> Result<CabinStatus> {
        self.query_status(name, true)
    }

    /// VM operations must not wait for pixel I/O or expose unverified paths.
    pub fn lifecycle_status(&self, name: &str) -> Result<CabinStatus> {
        let mut status = self.query_status(name, false)?;
        status.preview_path = None;
        status.preview_id = None;
        Ok(status)
    }

    fn query_status(&self, name: &str, verify: bool) -> Result<CabinStatus> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
        Ok(self.build_status(rec, None, verify))
    }

    /// 启动计算舱（默认硬件四隔离 + 宿主机活跃配额守卫 + 宿主机代理风险保护）
    pub fn start(&self, name: &str, auto_switch: bool, wait_ssh_secs: u64) -> Result<CabinStatus> {
        self.start_with_guard(
            name,
            auto_switch,
            wait_ssh_secs,
            StartProxyGuardOptions::from_env(),
        )
    }

    /// 带显式宿主机代理保护策略的启动入口
    pub fn start_with_guard(
        &self,
        name: &str,
        auto_switch: bool,
        wait_ssh_secs: u64,
        guard: StartProxyGuardOptions,
    ) -> Result<CabinStatus> {
        self.start_with_mode(name, auto_switch, wait_ssh_secs, guard, None)
    }

    /// Explicit settings apply to this boot only. Agent/MCP defaults never inherit a manual session.
    pub fn start_with_mode(
        &self,
        name: &str,
        auto_switch: bool,
        wait_ssh_secs: u64,
        guard: StartProxyGuardOptions,
        mode: Option<crate::LaunchMode>,
    ) -> Result<CabinStatus> {
        self.launch(name, auto_switch, wait_ssh_secs, guard, mode, None)
    }

    fn instance_key(&self, rec: &CabinRecord) -> String {
        use std::os::unix::fs::MetadataExt;
        let node = self.paths.tart_vms().ok()
            .and_then(|dir| dir.join(&rec.vm_name).symlink_metadata().ok())
            .map(|m| (m.dev(), m.ino(), m.created().ok()));
        format!("{}:{node:?}", rec.created_at)
    }

    // Desktop and helper follow their own app, including when it is renamed.
    // Synced CLI/MCP look only in Applications, never in PATH or the working directory.
    fn bundled_runner() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?;
        let relative = "Contents/Helpers/CabinRuntime.app";
        if dir.ends_with("Contents/MacOS") || dir.ends_with("Contents/Helpers") {
            let runner = dir.parent()?.join("Helpers/CabinRuntime.app");
            return runner.symlink_metadata().is_ok().then_some(runner);
        }
        if exe.starts_with("/Volumes") {
            let runner = dir.join("Cabin.app").join(relative);
            if runner.symlink_metadata().is_ok() { return Some(runner); }
        }
        let home = PathBuf::from(std::env::var_os("HOME")?);
        if !home.is_absolute() || !dir.ends_with(".local/bin") { return None; }
        [home.join("Applications/Cabin.app"), PathBuf::from("/Applications/Cabin.app")]
            .into_iter().map(|app| app.join(relative)).find(|path| path.symlink_metadata().is_ok())
    }

    // An explicit driver (including sandbox read-only wrappers) is authoritative.
    // Unsupported Tart features must stay on the full upstream runner.
    fn window_runner(&self, rec: &CabinRecord) -> Option<(PathBuf, bool)> {
        if self.config.tart_bin.is_some() || !rec.mounts.is_empty() {
            return None;
        }
        let runner = Self::bundled_runner().map(|path| (path, true)).or_else(|| {
            let current = self.paths.root.join("runtime/current");
            current.is_symlink().then(|| (current.join("CabinRuntime.app"), false))
        })?;
        let dir = self.paths.tart_vms().ok()?.join(&rec.vm_name);
        if dir.join("view.sock").as_os_str().len() >= 104
            || ["manifest.json", "overlay.asif", "state.vzvmsave"].iter().any(|p| dir.join(p).exists())
        { return None; }
        let cfg: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("config.json")).ok()?).ok()?;
        if cfg["version"] != 1 || cfg["os"] != "darwin" || cfg["arch"] != "arm64" || cfg["diskFormat"] != "raw" {
            return None;
        }
        Some(runner)
    }

    fn checked_runner(&self, rec: &CabinRecord) -> Result<Option<PathBuf>> {
        let Some((app, bundled)) = self.window_runner(rec) else { return Ok(None) };
        let app = if bundled {
            let desktop = app.ancestors().nth(3).ok_or_else(|| CabinError::InvalidArgument("无法定位 Cabin 应用。".into()))?;
            if app.ancestors().take(4).any(Path::is_symlink) || !Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict", r#"-R=anchor apple generic and identifier "com.cabin.desktop" and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#])
                .arg(desktop).status()?.success()
            {
                return Err(CabinError::InvalidArgument("内置接管引擎已被替换，请重新安装 Cabin。".into()));
            }
            app
        } else {
            let app = app.canonicalize().map_err(|_| CabinError::InvalidArgument("运行引擎缺失，请重新安装或切回上一版。".into()))?;
            if !app.starts_with(self.paths.root.join("runtime").canonicalize()?) {
                return Err(CabinError::InvalidArgument("运行引擎不在安装目录内。".into()));
            }
            app
        };
        let requirement = if bundled {
            r#"-R=anchor apple generic and identifier "dev.cabin.runtime" and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#
        } else { "-R=identifier dev.cabin.runtime" };
        let bin = app.join("Contents/MacOS/tart");
        if !bin.is_file() || bin.is_symlink() || !Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict", requirement]).arg(&app).status()?.success()
        {
            return Err(CabinError::InvalidArgument("运行引擎校验失败，未切换或重启计算舱。请重新安装或切回上一版。".into()));
        }
        Ok(Some(bin))
    }

    /// Only for an explicit desktop reveal/copy. Never include this in CabinStatus.
    pub fn screen_password(&self, name: &str, instance: &str) -> Result<String> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg.cabins.get(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        if self.instance_key(rec) != instance {
            return Err(CabinError::InvalidArgument("计算舱已更换，请刷新后重试。".into()));
        }
        Ok(rec.vnc_password.clone())
    }

    pub fn save_desktop_mode(&self, name: &str, instance: &str, mode: crate::LaunchMode) -> Result<()> {
        let (_writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg.cabins.get_mut(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        if self.instance_key(rec) != instance {
            return Err(CabinError::InvalidArgument("计算舱已更换，请刷新后再设置。".into()));
        }
        rec.desktop_mode = Some(mode);
        reg.save(&self.paths)
    }

    pub fn launch_desktop(
        &self, name: &str, instance: &str, mode: crate::LaunchMode, restart_pid: Option<i32>,
        switch_from: Option<SwitchFrom>, guard: StartProxyGuardOptions,
    ) -> Result<CabinStatus> {
        let desktop = DesktopLaunch { instance, restart: restart_pid, switch_from };
        self.launch(name, desktop.switch_from.is_some(), 90, guard, Some(mode), Some(desktop))
    }

    fn switch_out(&self, reg: &mut Registry, others: &[String], expected: Option<&SwitchFrom>) -> Result<()> {
        let changed = || CabinError::InvalidArgument("无法确认要停止的计算舱。请刷新状态，确认工作已保存后单独停止。".into());
        let [vm] = others else { return Err(changed()) };
        let name = vm.strip_prefix("cabin-").ok_or_else(changed)?;
        let old = reg.cabins.get_mut(name).ok_or_else(changed)?;
        if self.config.max_active_cabins != 1 || old.vm_name != *vm || old.name != name {
            return Err(changed());
        }
        let (pid, _) = crate::tart_window::running(vm).ok_or_else(changed)?;
        if old.daemon_pid != Some(pid as u32)
            || expected.is_some_and(|e| e.name != name || e.pid != pid || e.instance != self.instance_key(old))
            || !crate::tart_window::owns_disk(&self.paths.tart_vms()?.join(vm), pid)
        {
            return Err(changed());
        }
        self.tart.stop(vm)?;
        let inventory = self.tart.list()?;
        if !inventory.iter().any(|v| v.name == *vm && !v.running) || inventory.iter().any(|v| v.running)
            || crate::tart_window::owns_disk(&self.paths.tart_vms()?.join(vm), pid)
        {
            return Err(CabinError::InvalidArgument("尚未确认原计算舱已停止或配额已释放，未启动新舱。请重新检测。".into()));
        }
        old.daemon_pid = None;
        reg.save(&self.paths)?;
        stop_proxy_tunnel(&self.paths, name);
        clear_proxy_baseline(&self.paths, name);
        close_control_master(&self.paths.ssh_control_socket(name));
        self.record_activity("switch", "stop", Some(name), true, 0, "已按切换请求停止原计算舱");
        Ok(())
    }

    fn launch(
        &self, name: &str, auto_switch: bool, wait_ssh_secs: u64, guard: StartProxyGuardOptions,
        mode: Option<crate::LaunchMode>, desktop: Option<DesktopLaunch<'_>>,
    ) -> Result<CabinStatus> {
        let (writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

        let vms = self.tart.list()?;
        let already_running = vms.iter().any(|v| v.name == rec.vm_name && v.running);
        let restart = desktop.as_ref().and_then(|d| d.restart);
        if desktop.as_ref().is_some_and(|d| d.instance != self.instance_key(&rec)) {
            return Err(CabinError::InvalidArgument("计算舱已更换，未启动。".into()));
        }
        let silent_desktop = desktop.is_some() && self.window_runner(&rec).is_some();
        let next_mode = |mut m: crate::LaunchMode| {
            if silent_desktop { m.native = false; }
            m
        };
        let mode = mode.map(next_mode);
        if restart.is_some() && (!already_running || auto_switch || rec.desktop_mode.map(next_mode) != mode) {
            return Err(CabinError::InvalidArgument("运行状态或设置已变化，请刷新后再重启。".into()));
        }
        if already_running && restart.is_none() && mode.is_some() {
            return Err(CabinError::InvalidArgument("计算舱已运行。要操作桌面请点「接管」；声音和剪贴板更改需要重启。".into()));
        }

        let reuse = already_running && restart.is_none();
        let pre_snapshot = startup_proxy(|| self.inspect_proxy(), None);
        let assessment = evaluate_pre_start(&pre_snapshot, reuse, guard);
        if assessment.blocked {
            let msg = format_blocked_message(&assessment);
            self.record_activity(
                "proxy_guard",
                "proxy_start_blocked",
                Some(name),
                false,
                0,
                &assessment.reason,
            );
            return Err(CabinError::ProxyStartupBlocked(msg));
        }

        let others: Vec<_> = vms.iter().filter(|v| v.running && v.name != rec.vm_name)
            .map(|v| v.name.clone()).collect();
        let full = !reuse && others.len() >= self.config.max_active_cabins;
        if full && !auto_switch {
            return Err(CabinError::ActiveLimitReached {
                active: others.len(), limit: self.config.max_active_cabins, running: others.join(", "),
            });
        }
        let confirmed = desktop.as_ref().and_then(|d| d.switch_from.as_ref());
        if confirmed.is_some() && !full {
            return Err(CabinError::InvalidArgument("运行状态已变化，请刷新后再启动。".into()));
        }

        // An idempotent start must not silently acknowledge a proxy change.
        let existing = if reuse { load_proxy_baseline(&self.paths, name)? } else { None };
        let baseline = if let Some(base) = existing {
            self.verify_baseline_now(name, Some(&base), "reuse")?;
            Some(base)
        } else if pre_snapshot.has_active_proxy() {
            let base = HostProxyBaseline::from_snapshot(Some(name), &pre_snapshot);
            save_proxy_baseline(&self.paths, name, &base)?;
            Some(base)
        } else {
            clear_proxy_baseline(&self.paths, name);
            None
        };

        if !already_running || restart.is_some() {
            let runner = self.checked_runner(&rec)?;
            if full {
                if !vms.iter().any(|v| v.name == rec.vm_name && !v.running) {
                    return Err(CabinError::InvalidArgument("找不到待启动的计算舱，未停止原计算舱。".into()));
                }
                self.switch_out(&mut reg, &others, confirmed)?;
                self.verify_baseline_now(name, baseline.as_ref(), "switch")?;
            }

            if let Some(pid) = restart {
                if crate::tart_window::running(&rec.vm_name).map(|(id, _)| id) != Some(pid) {
                    return Err(CabinError::InvalidArgument("当前运行的计算舱已变化，未停止。".into()));
                }
                self.tart.stop(&rec.vm_name)?;
                close_control_master(&self.paths.ssh_control_socket(name));
                stop_proxy_tunnel(&self.paths, name);
                self.verify_baseline_now(name, baseline.as_ref(), "restart")?;
            }
            let mut mounts = rec.mounts.clone();
            // 自动挂载宿主机专属收件箱到舱内 /Volumes/My Shared Files/inbox（VirtioFS 零拷贝通道，且严格隔离其他宿主目录）
            let artifacts_dir = self.paths.cabin_artifacts(&rec.name);
            let _ = std::fs::create_dir_all(&artifacts_dir);
            let inbox_mount = format!("inbox:{}", artifacts_dir.display());
            if !mounts.iter().any(|m| m.starts_with("inbox:")) {
                mounts.push(inbox_mount);
            }

            let pid = self.tart.spawn_isolated(
                &rec.vm_name,
                &StartOptions {
                    mode: mode.unwrap_or(crate::LaunchMode {
                        native: false,
                        isolate_audio: rec.isolate_audio,
                        isolate_clipboard: rec.isolate_clipboard,
                    }),
                    mounts,
                    log_file: self.paths.cabin_log(&rec.name),
                },
                runner.as_deref(),
            )?;

            if let Some(entry) = reg.cabins.get_mut(name) {
                if desktop.is_some() {
                    entry.desktop_mode = mode;
                }
                entry.daemon_pid = Some(pid);
                entry.last_started_at = Some(now_unix());
            }
            reg.save(&self.paths)?;
        }

        drop(writer);
        if wait_ssh_secs > 0 {
            let owner = self.instance_key(&rec);
            let started = Instant::now();
            let budget = Duration::from_secs(wait_ssh_secs);
            let ip = self.wait_ready(&rec, budget, baseline.as_ref())?;
            self.verify_baseline_now(name, baseline.as_ref(), "post-start")?;
            // Only the read-only probe can return unknown. Never replay a sync, a
            // guest command or a failed identity check. Share the original boot budget.
            let network = self.ensure_network(name);
            if !reuse && network.is_ok_and(|state| state.mode == "unknown")
                && budget.saturating_sub(started.elapsed()) > Duration::from_secs(1)
            {
                thread::sleep(Duration::from_secs(1));
                let remaining = budget.saturating_sub(started.elapsed());
                let ready_ip = self.wait_ready(&rec, remaining, baseline.as_ref())?;
                let current = Registry::load(&self.paths)?;
                if ready_ip != ip || !current.cabins.get(name).is_some_and(|c| {
                    self.instance_key(c) == owner && c.daemon_pid == reg.cabins[name].daemon_pid
                        && c.ssh_user == rec.ssh_user && c.ssh_key == rec.ssh_key
                }) {
                    return Err(CabinError::Login("计算舱或连接设置已变化，未重试网络检查。请刷新状态。"));
                }
                self.verify_baseline_now(name, baseline.as_ref(), "post-start")?;
                let _ = self.ensure_network(name);
            }
            self.verify_baseline_now(name, baseline.as_ref(), "post-net-sync")?;
        }
        self.lifecycle_status(name)
    }

    /// 启动前评估宿主机代理风险（供桌面端在点击启动时决定是否先弹出确认提示）
    pub fn assess_start_proxy_risk(&self, name: &str) -> Result<PreStartAssessment> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
        let vms = self.tart.list()?;
        let already_running = vms.iter().any(|v| v.name == rec.vm_name && v.running);
        let pre_snapshot = startup_proxy(|| self.inspect_proxy(), None);
        Ok(evaluate_pre_start(
            &pre_snapshot,
            already_running,
            StartProxyGuardOptions::from_env(),
        ))
    }

    /// 校验计算舱关联的宿主机代理基线是否仍连续可用（无代理或无基线时直接通过）
    pub fn verify_cabin_proxy_guard(&self, name: &str, phase: &str) -> Result<()> {
        let baseline = load_proxy_baseline(&self.paths, name)?;
        self.verify_baseline_now(name, baseline.as_ref(), phase)
    }

    /// 显式按当前宿主机代理状态刷新指定计算舱的基线（用于正常切换代理端口/关闭代理后免停舱脱困）
    pub fn refresh_proxy_baseline(&self, name: &str) -> Result<HostProxyBaseline> {
        let reg = Registry::load(&self.paths)?;
        if !reg.cabins.contains_key(name) {
            return Err(CabinError::NotFound(name.to_string()));
        }
        let current = self.inspect_proxy();
        let baseline = HostProxyBaseline::from_snapshot(Some(name), &current);
        let summary = if baseline.had_active_proxy {
            save_proxy_baseline(&self.paths, name, &baseline)?;
            match &baseline.proxy {
                Some(p) => format!("已刷新代理基线至 {}:{}", p.host, p.port),
                None => "已刷新代理基线".into(),
            }
        } else {
            clear_proxy_baseline(&self.paths, name);
            "宿主机当前无活跃代理，已清除旧代理基线".into()
        };
        self.record_activity(
            "proxy_guard",
            "proxy_baseline_refreshed",
            Some(name),
            true,
            0,
            summary,
        );
        Ok(baseline)
    }

    fn verify_or_ack_proxy_guard(
        &self,
        name: &str,
        phase: &str,
        acknowledge_proxy_change: bool,
    ) -> Result<()> {
        match self.verify_cabin_proxy_guard(name, phase) {
            Ok(()) => Ok(()),
            Err(CabinError::HostProxyInterrupted(_)) if acknowledge_proxy_change => {
                let _ = self.refresh_proxy_baseline(name)?;
                Ok(())
            }
            Err(err) => Err(err),
        }
    }

    fn verify_baseline_now(
        &self,
        name: &str,
        baseline: Option<&HostProxyBaseline>,
        phase: &str,
    ) -> Result<()> {
        let Some(base) = baseline else {
            return Ok(());
        };
        if !base.had_active_proxy {
            return Ok(());
        }
        let current = if matches!(phase, "startup" | "post-start" | "post-net-sync" | "restart") {
            startup_proxy(|| self.inspect_proxy(), Some(base))
        } else {
            self.inspect_proxy()
        };
        if let Err(interrupted) = verify_continuity(base, &current, phase) {
            let msg = interrupted.format_message_for_cabin(Some(name));
            self.record_activity(
                "proxy_guard",
                "proxy_interrupted",
                Some(name),
                false,
                0,
                &msg,
            );
            return Err(CabinError::HostProxyInterrupted(msg));
        }
        Ok(())
    }

/// 探测计算舱当前网络状态（不主动破坏现有隧道）
pub fn network_state(&self, name: &str) -> Result<NetworkState> {
    let reg = Registry::load(&self.paths)?;
    let rec = reg
        .cabins
        .get(name)
        .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
    let running = self
        .tart
        .get(&rec.vm_name)
        .map(|i| i.running)
        .unwrap_or(false);
    if !running {
        return Ok(NetworkState {
            cabin: name.to_string(),
            mode: "stopped".into(),
            online: false,
            host_proxy_port: None,
            summary: "计算舱未运行".into(),
        });
    }
    let target = self.ssh_target(name, false)?;
    Ok(probe_network_state(name, &target))
}

/// 幂等网络自愈：健康时秒级返回，断连或宿主机代理端口变化时自动重建
pub fn ensure_network(&self, name: &str) -> Result<NetworkState> {
    let reg = Registry::load(&self.paths)?;
    let rec = reg
        .cabins
        .get(name)
        .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
    let target = self.ssh_target(name, false)?;
    ensure_guest_network(&self.paths, name, &target, &rec.vnc_password)
}

/// 显式重建宿主机外网/代理桥接到指定运行中的计算舱
pub fn sync_network(&self, name: &str) -> Result<NetSyncReport> {
    let reg = Registry::load(&self.paths)?;
    let rec = reg
        .cabins
        .get(name)
        .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
    let target = self.ssh_target(name, false)?;
    sync_guest_network(&self.paths, name, &target, &rec.vnc_password)
}

pub fn list_events(&self, cabin: Option<&str>, limit: usize) -> Vec<CabinEvent> {
    read_events(&self.paths, cabin, limit)
}

pub fn record_activity(
    &self,
    caller: &str,
    action: &str,
    cabin: Option<&str>,
    ok: bool,
    duration_ms: u64,
    summary: impl Into<String>,
) {
    record_event(&self.paths, caller, action, cabin, ok, duration_ms, summary);
}

    /// Record the result, never the command, prompt, working directory or output.
    pub fn record_execution(&self, caller: &str, action: &str, name: &str, started: Instant, result: &Result<ExecOutput>) {
        let code = result.as_ref().ok().map(|out| out.exit_code);
        let summary = code.map(|n| format!("退出码 {n}")).unwrap_or_else(|| "未取得执行结果".into());
        self.record_activity(caller, action, Some(name), code == Some(0), started.elapsed().as_millis() as u64, summary);
    }

    pub fn stop(&self, name: &str) -> Result<CabinStatus> {
        self.stop_checked(name, None)
    }

    pub fn stop_checked(&self, name: &str, expected: Option<(&str, Option<i32>)>) -> Result<CabinStatus> {
        let (_writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

        if let Some((instance, pid)) = expected {
            if self.instance_key(&rec) != instance || crate::tart_window::running(&rec.vm_name).map(|p| p.0) != pid {
                return Err(CabinError::InvalidArgument("运行实例已变化，请刷新后再停止。".into()));
            }
        }
        if let Ok(info) = self.tart.get(&rec.vm_name) {
            if info.running {
                self.tart.stop(&rec.vm_name)?;
            }
        }
        stop_proxy_tunnel(&self.paths, name);
        clear_proxy_baseline(&self.paths, name);
        close_control_master(&self.paths.ssh_control_socket(name));
        if let Some(entry) = reg.cabins.get_mut(name) {
            entry.daemon_pid = None;
        }
        reg.save(&self.paths)?;
        self.lifecycle_status(name)
    }

    // A dot keeps temporary and versioned VM names outside the cabin namespace.
    fn storage_id() -> Result<String> {
        use std::io::Read;
        let mut bytes = [0; 16];
        std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
        Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
    }

    fn verify_clone(&self, vm: &str, cpu: u32, memory_mb: u32) -> Result<()> {
        let info = self.tart.get(vm)?;
        if info.running || info.cpu != cpu || info.memory_mb != memory_mb || cpu == 0 || memory_mb == 0 {
            return Err(CabinError::Snapshot("磁盘副本未通过校验，未删除原盘。".into()));
        }
        Ok(())
    }

    fn discard_clone(&self, name: &str, vm: &str) {
        if self.tart.delete(vm).is_err() {
            self.record_activity("core", "storage_cleanup", Some(name), false, 0,
                format!("未能清理磁盘 {vm}，请核对后处理。"));
        }
    }

    /// 秒级 APFS 快照（若正在运行先短停确保文件系统一致性，再按原状态恢复）
    pub fn snapshot(&self, name: &str, tag: &str, note: Option<String>) -> Result<SnapshotRecord> {
        validate_name(tag)?;
        let (writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg.storage_record(name)?.clone();
        let previous = rec.snapshots.iter().find(|s| s.tag == tag);
        let snap_vm = format!("{}.{}", snapshot_vm_name(name, tag), Self::storage_id()?);
        let source = self.tart.get(&rec.vm_name)?;
        let mut previous_mode = crate::tart_window::running(&rec.vm_name).map(|(_, m)| m);
        if source.running {
            self.verify_cabin_proxy_guard(name, "restart")?;
            // An explicitly allowed offline boot has no active baseline. Check
            // the next boot before stopping, not just when trying to resume.
            let proxy = startup_proxy(|| self.inspect_proxy(), None);
            let assessment = evaluate_pre_start(&proxy, false, StartProxyGuardOptions::default());
            if assessment.blocked {
                return Err(CabinError::Snapshot(format!(
                    "{} 快照需要短暂停机再启动。未停止计算舱，也未创建快照。请在代理恢复后重试。", assessment.reason
                )));
            }
            // A snapshot should never steal focus, even if the original start used --native.
            if self.checked_runner(&rec)?.is_some() {
                if let Some(mode) = &mut previous_mode { mode.native = false; }
            }
            self.tart.stop(&rec.vm_name)?;
            thread::sleep(Duration::from_secs(1));
            if self.tart.get(&rec.vm_name)?.running {
                return Err(CabinError::Snapshot("尚未确认计算舱停止，未创建快照。".into()));
            }
            stop_proxy_tunnel(&self.paths, name);
            close_control_master(&self.paths.ssh_control_socket(name));
        }

        let snap = SnapshotRecord {
            tag: tag.to_string(),
            vm_name: snap_vm,
            created_at: now_unix(),
            note,
        };
        // Publish through the registry only after the new clone is readable.
        // A failed clone or registry write leaves the previous tag usable.
        let saved = self.tart.clone_vm(&rec.vm_name, &snap.vm_name).and_then(|()| {
            let result = self.verify_clone(&snap.vm_name, source.cpu, source.memory_mb).and_then(|()| {
                if let Some(entry) = reg.cabins.get_mut(name) {
                    entry.snapshots.retain(|s| s.tag != tag);
                    entry.snapshots.push(snap.clone());
                }
                reg.save(&self.paths)
            });
            if result.is_err() {
                self.discard_clone(name, &snap.vm_name);
            } else if let Some(old) = previous {
                self.discard_clone(name, &old.vm_name);
            }
            result
        });
        drop(writer);

        if source.running {
            // A snapshot is not consent to bypass the startup proxy guard.
            let resumed = self.verify_cabin_proxy_guard(name, "restart").and_then(|()| {
                self.start_with_mode(name, false, 60, StartProxyGuardOptions::default(), previous_mode)
            });
            if let Err(err) = resumed {
                let outcome = if saved.is_ok() { "快照已保存" } else { "快照未保存" };
                return Err(CabinError::Snapshot(format!("{outcome}，未确认计算舱已恢复。请检查运行状态：{err}")));
            }
        }
        saved?;
        Ok(snap)
    }

    /// 秒级回滚到指定快照（先克隆校验再切换，绝不裸删原舱）
    pub fn rollback(&self, name: &str, tag: &str) -> Result<CabinStatus> {
        let (_writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg.storage_record(name)?.clone();
        let snap = rec
            .snapshots
            .iter()
            .find(|s| s.tag == tag)
            .cloned()
            .ok_or_else(|| CabinError::SnapshotNotFound(name.to_string(), tag.to_string()))?;

        if !self.tart.exists(&snap.vm_name)? {
            return Err(CabinError::SnapshotNotFound(
                name.to_string(),
                tag.to_string(),
            ));
        }

        let id = Self::storage_id()?;
        let tmp_vm = format!("{}.rollback-{id}", rec.vm_name);
        let backup = format!("{}.before-{id}", rec.vm_name);
        self.tart.clone_vm(&snap.vm_name, &tmp_vm)?;
        let switch = (|| -> Result<()> {
            self.tart.set_resources(&tmp_vm, rec.cpu, rec.memory_mb)?;
            self.verify_clone(&tmp_vm, rec.cpu, rec.memory_mb)?;
            if self.tart.get(&rec.vm_name)?.running {
                self.tart.stop(&rec.vm_name)?;
                thread::sleep(Duration::from_secs(1));
            }
            stop_proxy_tunnel(&self.paths, name);
            clear_proxy_baseline(&self.paths, name);
            close_control_master(&self.paths.ssh_control_socket(name));
            if let Some(entry) = reg.cabins.get_mut(name) { entry.daemon_pid = None; }
            reg.save(&self.paths)?;
            self.tart.rename(&rec.vm_name, &backup)?;
            let promoted = self.tart.rename(&tmp_vm, &rec.vm_name)
                .and_then(|()| self.verify_clone(&rec.vm_name, rec.cpu, rec.memory_mb));
            if let Err(err) = promoted {
                // Tart refuses to overwrite a destination. On an ambiguous result
                // keep both disks rather than guessing which one to remove.
                if self.tart.rename(&backup, &rec.vm_name).and_then(|()| self.tart.get(&rec.vm_name)).is_err() {
                    return Err(CabinError::Snapshot(format!("回滚未完成，原盘保留在 {backup}。请勿重建同名舱，先核对磁盘。")));
                }
                return Err(err);
            }
            Ok(())
        })();
        if let Err(err) = switch {
            self.discard_clone(name, &tmp_vm);
            return Err(err);
        }
        self.discard_clone(name, &backup);
        self.lifecycle_status(name)
    }

    pub fn delete(&self, name: &str) -> Result<()> {
        let _guard = self.lock_preview(name)?;
        let (_writer, mut reg) = Registry::for_update(&self.paths)?;
        let rec = reg.storage_record(name)?.clone();
        reg.cabins.remove(name);
        if self
            .tart
            .get(&rec.vm_name)
            .map(|i| i.running)
            .unwrap_or(false)
        {
            let _ = self.tart.stop(&rec.vm_name);
            thread::sleep(Duration::from_secs(1));
        }
        if self.tart.exists(&rec.vm_name)? {
            self.tart.delete(&rec.vm_name)?;
        }
        for snap in &rec.snapshots {
            if self.tart.exists(&snap.vm_name)? {
                let _ = self.tart.delete(&snap.vm_name);
            }
        }
        stop_proxy_tunnel(&self.paths, name);
        clear_proxy_baseline(&self.paths, name);
        close_control_master(&self.paths.ssh_control_socket(name));
        let _ = std::fs::remove_file(self.paths.cabin_log(name));
        reg.save(&self.paths)?;
        // Explicit deletion ends trust for this name. Stop and rollback retain it.
        let _ = std::fs::remove_file(self.paths.known_hosts(name));
        // The VM and registration are gone. Report housekeeping separately;
        // create() also retries cleanup before reusing a name.
        if let Err(e) = self.clear_preview(name) {
            self.record_activity("core", "preview_cleanup", Some(name), false, 0, e.to_string());
        }
        Ok(())
    }

    pub fn exec(&self, name: &str, cmd: &str, forward_agent: bool) -> Result<ExecOutput> {
        self.exec_with_options(name, cmd, forward_agent, None, None)
    }

    pub fn exec_with_options(
        &self,
        name: &str,
        cmd: &str,
        forward_agent: bool,
        cwd: Option<&str>,
        timeout_secs: Option<u64>,
    ) -> Result<ExecOutput> {
        self.exec_with_guard(name, cmd, forward_agent, cwd, timeout_secs, false)
    }

    pub fn exec_with_guard(
        &self,
        name: &str,
        cmd: &str,
        forward_agent: bool,
        cwd: Option<&str>,
        timeout_secs: Option<u64>,
        acknowledge_proxy_change: bool,
    ) -> Result<ExecOutput> {
        self.verify_or_ack_proxy_guard(name, "pre-exec", acknowledge_proxy_change)?;
        let target = self.ssh_target(name, forward_agent)?;
        target.exec_with_options(cmd, cwd, timeout_secs)
    }

    /// 给舱内 Agent（默认 `pi -p`）派活并返回结果
    pub fn dispatch(
        &self,
        name: &str,
        prompt: &str,
        workdir: Option<&str>,
        agent_cmd: Option<&str>,
    ) -> Result<ExecOutput> {
        self.dispatch_with_guard(name, prompt, workdir, agent_cmd, false)
    }

    pub fn dispatch_with_guard(
        &self,
        name: &str,
        prompt: &str,
        workdir: Option<&str>,
        agent_cmd: Option<&str>,
        acknowledge_proxy_change: bool,
    ) -> Result<ExecOutput> {
        self.verify_or_ack_proxy_guard(name, "pre-dispatch", acknowledge_proxy_change)?;
        // Only exec -A / forward_agent:true opts in to agent forwarding.
        let target = self.ssh_target(name, false)?;
        let runner = agent_cmd.unwrap_or("pi -p");
        let quoted_prompt = shell_quote(prompt);
        let cmd = match workdir {
            Some(dir) => format!("cd {} && {runner} {quoted_prompt}", shell_quote(dir)),
            None => format!("{runner} {quoted_prompt}"),
        };
        target.exec(&cmd)
    }

    pub fn push(&self, name: &str, local_path: &Path, remote_path: &str) -> Result<()> {
        let target = self.ssh_target(name, false)?;
        target.push(local_path, remote_path)
    }

    /// 把舱内产物（如 .dmg / 日志 / 报告）拉到宿主机 ~/.cabin/artifacts/<name>/ 收件箱
    pub fn pull(&self, name: &str, remote_path: &str, local_dest: Option<&Path>) -> Result<PathBuf> {
        let target = self.ssh_target(name, false)?;
        let dest = match local_dest {
            Some(p) => p.to_path_buf(),
            None => {
                let file_name = Path::new(remote_path)
                    .file_name()
                    .map(|f| f.to_string_lossy().to_string())
                    .unwrap_or_else(|| "artifact".to_string());
                self.paths.cabin_artifacts(name).join(file_name)
            }
        };
        target.pull(remote_path, &dest)?;
        Ok(dest)
    }

    /// 零打扰抓一张舱内桌面 PNG 预览图
    pub fn screen(&self, name: &str, out_path: Option<&Path>) -> Result<PathBuf> {
        let dest = match out_path {
            None => self.paths.cabin_preview(name),
            Some(dir) if dir.is_dir() => dir.join("cabin_preview.png"),
            Some(path) if matches!(path.as_os_str().as_encoded_bytes().rsplit(|c| *c == b'/').next(), Some(b"" | b"." | b"..")) => {
                return Err(CabinError::InvalidArgument("目录形式的截图目标必须是已有目录".into()));
            }
            Some(path) => path.to_path_buf(),
        };
        let (_, warning) = self.capture(name, &dest, if out_path.is_some() { Capture::Export } else { Capture::Cli })?;
        if let Some(message) = warning {
            use std::io::Write;
            let _ = writeln!(std::io::stderr(), "{message}");
        }
        Ok(dest)
    }

    /// Viewing a screen is not consent to grant remote management privileges.
    pub fn ensure_remote_desktop(&self, name: &str) -> Result<(String, String, String)> {
        self.remote_desktop_checked(name, None)
    }

    pub fn remote_desktop_checked(&self, name: &str, expected: Option<(&str, Option<i32>, &str)>) -> Result<(String, String, String)> {
        let changed = || CabinError::Login("计算舱或连接地址已变化，请刷新后重试。");
        let before = self.lifecycle_status(name)?;
        if !before.running { return Err(CabinError::NotRunning(name.into())); }
        if expected.is_some_and(|(id, pid, ip)| id != before.instance_key || pid != before.running_pid || Some(ip) != before.ip.as_deref()) {
            return Err(changed());
        }
        let reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
        let Some(ip) = self.tart.ip(&rec.vm_name)? else {
            return Err(CabinError::NotRunning(name.to_string()));
        };

        if self.instance_key(rec) != before.instance_key || before.ip.as_ref() != Some(&ip) { return Err(changed()); }
        // A reachable VNC port alone does not identify the guest. Check SSH
        // before handing the address or an auto-login credential to a viewer.
        let target = self.target_at(rec, ip.clone(), false)?;
        if !target.probe()? {
            return Err(CabinError::Login("暂时无法登录计算舱，未连接屏幕共享。请检查远程登录和公钥授权。"));
        }
        if !probe_rfb_banner(&ip, Duration::from_secs(2)) {
            return Err(CabinError::Login("暂时无法连接。若尚未开启屏幕共享，请在计算舱的「系统设置 → 通用 → 共享」中开启，再重试。"));
        }
        let after = self.lifecycle_status(name)?;
        if !after.running || before.instance_key != after.instance_key || before.running_pid != after.running_pid
            || after.ip.as_ref() != Some(&ip) || after.ssh_user != rec.ssh_user { return Err(changed()); }
        Ok((ip, rec.ssh_user.clone(), rec.vnc_password.clone()))
    }

    pub fn focus_native(&self, name: &str) -> Result<()> {
        self.focus_checked(name, None)
    }

    pub fn focus_checked(&self, name: &str, expected: Option<(&str, i32)>) -> Result<()> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg.cabins.get(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        if expected.is_some_and(|(key, _)| self.instance_key(rec) != key) {
            return Err(CabinError::InvalidArgument("计算舱已更换，请刷新后再接管。".into()));
        }
        if !self.tart.get(&rec.vm_name)?.running {
            return Err(CabinError::NotRunning(name.into()));
        }
        crate::tart_window::focus(&rec.vm_name, &self.paths.tart_vms()?.join(&rec.vm_name), expected.map(|p| p.1))
    }

    /// 显式选择系统屏幕共享时使用，不是原生窗口的失败回退。
    pub fn open_desktop(&self, name: &str) -> Result<String> {
        let (ip, user, _) = self.ensure_remote_desktop(name)?;
        let url = format!("vnc://{user}@{ip}:5900");
        let out = Command::new("open").arg(&url).output()?;
        if !out.status.success() {
            return Err(CabinError::CommandFailed {
                cmd: format!("open {url}"),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
            });
        }
        Ok(url)
    }

    fn ssh_target(&self, name: &str, forward_agent: bool) -> Result<SshTarget> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
        let Some(ip) = self.tart.ip(&rec.vm_name)? else {
            return Err(CabinError::NotRunning(name.to_string()));
        };
        self.target_at(rec, ip, forward_agent)
    }

    pub fn verify_login(&self, name: &str, expected: Option<(&str, Option<i32>)>) -> Result<String> {
        let before = self.lifecycle_status(name)?;
        if !before.running { return Err(CabinError::NotRunning(name.into())); }
        let changed = || CabinError::Login("计算舱或连接设置已变化，请重新验证。");
        if expected.is_some_and(|(id, pid)| id != before.instance_key || pid != before.running_pid) {
            return Err(changed());
        }
        if before.ip.is_none() { return Err(CabinError::Login("尚未取得计算舱地址，请稍后重试。")); }
        self.verify_cabin_proxy_guard(name, "login-check")?;
        let target = self.ssh_target(name, false)?;
        if before.ip.as_ref() != Some(&target.host) || before.ssh_user != target.user { return Err(changed()); }
        target.verify_login()?;
        let after = self.lifecycle_status(name)?;
        if !after.running || after.instance_key != before.instance_key || after.running_pid != before.running_pid
            || after.ip != before.ip || after.ssh_user != target.user || self.ssh_target(name, false)?.key != target.key
        { return Err(changed()); }
        Ok(target.user)
    }

    /// Derive only the public half of the key actually used by this cabin. A sibling
    /// .pub file can be stale, unrelated, or even contain private key material.
    pub fn login_public_key(&self, name: &str, instance: &str) -> Result<String> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg.cabins.get(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        if self.instance_key(rec) != instance { return Err(CabinError::Login("计算舱已变化，请刷新后再试。")); }
        let key = rec.ssh_key.clone().or_else(|| self.config.effective_ssh_key(&self.paths))
            .filter(|k| Path::new(k).is_file()).ok_or(CabinError::Login("未找到本舱的登录密钥，请检查密钥配置。"))?;
        let out = Command::new("/usr/bin/ssh-keygen").args(["-y", "-P", "", "-f", &key])
            .stdin(std::process::Stdio::null()).output()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let mut fields = text.split_whitespace();
        match (out.status.success(), fields.next(), fields.next()) {
            (true, Some(kind), Some(body)) if kind.starts_with("ssh-") || kind.starts_with("ecdsa-") || kind.starts_with("sk-") =>
                Ok(format!("{kind} {body}")),
            _ => Err(CabinError::Login("无法读取公钥。若密钥已加密，请自行核对对应的公钥文件。")),
        }
    }

    pub fn ssh_terminal_command(&self, name: &str) -> Result<String> {
        let target = self.ssh_target(name, false)?;
        if !target.probe()? {
            return Err(CabinError::InvalidArgument("暂时无法登录计算舱，请检查远程登录和公钥授权。".into()));
        }
        target.terminal_command()
    }

    fn target_at(&self, rec: &CabinRecord, ip: String, forward_agent: bool) -> Result<SshTarget> {
        crate::config::validate_name(&rec.name)?;
        Ok(SshTarget {
            user: rec.ssh_user.clone(),
            host: ip,
            key: rec.ssh_key.clone().or_else(|| self.config.effective_ssh_key(&self.paths)),
            forward_agent,
            control_path: Some(self.paths.ssh_control_socket(&rec.name)),
            known_hosts: self.paths.known_hosts(&rec.name),
        })
    }

    fn wait_ready(
        &self,
        rec: &CabinRecord,
        timeout: Duration,
        baseline: Option<&HostProxyBaseline>,
    ) -> Result<String> {
        let deadline = Instant::now() + timeout;
        let mut last_ip: Option<String> = None;
        while Instant::now() < deadline {
            self.verify_baseline_now(&rec.name, baseline, "startup")?;
            if let Ok(Some(ip)) = self.tart.ip(&rec.vm_name) {
                last_ip = Some(ip.clone());
                match self.target_at(rec, ip.clone(), false)?.probe() {
                    Ok(true) => return Ok(ip),
                    Ok(false) | Err(CabinError::HostUnavailable) => (),
                    Err(e) => return Err(e),
                }
            }
            thread::sleep(Duration::from_secs(1));
        }
        let detail = last_ip
            .map(|ip| format!("已取得「{}」的地址 {ip}，但尚未建立登录连接。请检查远程登录和账号 {} 的公钥授权。", rec.name, rec.ssh_user))
            .unwrap_or_else(|| format!("暂未取得「{}」的网络地址，请稍后重新检查运行状态。", rec.name));
        Err(CabinError::BootTimeout(detail))
    }

    fn build_status(&self, rec: &CabinRecord, cached_list: Option<&[TartListItem]>, verify: bool) -> CabinStatus {
        let (state, running, size_gb, disk_quota_gb, cpu, memory_mb) =
            match self.tart.get(&rec.vm_name) {
                Ok(info) => (
                    info.state,
                    info.running,
                    info.size_gb,
                    info.disk_gb,
                    info.cpu,
                    info.memory_mb,
                ),
                Err(_) => {
                    if let Some(list) = cached_list {
                        if let Some(item) = list.iter().find(|i| i.name == rec.vm_name) {
                            (
                                item.state.clone(),
                                item.running,
                                item.size_gb.to_string(),
                                item.disk_gb,
                                rec.cpu,
                                rec.memory_mb,
                            )
                        } else {
                            ("missing".into(), false, "0".into(), 0, rec.cpu, rec.memory_mb)
                        }
                    } else {
                        ("missing".into(), false, "0".into(), 0, rec.cpu, rec.memory_mb)
                    }
                }
            };

        let ip = if running {
            self.tart.ip(&rec.vm_name).ok().flatten()
        } else {
            None
        };
        let vnc_url = ip
            .as_ref()
            .map(|addr| format!("vnc://{}@{}:5900", rec.ssh_user, addr));
        let preview = self.latest_preview(rec, verify);
        let preview_unreadable = preview.is_err();
        let (preview_path, preview_id) = preview.ok().flatten()
            .map(|(path, id)| (path.to_string_lossy().into_owned(), id)).unzip();

        let process = running.then(|| crate::tart_window::running(&rec.vm_name)).flatten();
        CabinStatus {
            name: rec.name.clone(),
            vm_name: rec.vm_name.clone(),
            blueprint: rec.blueprint.clone(),
            base_image: rec.base_image.clone(),
            project: rec.project.clone(),
            state,
            running,
            cpu,
            memory_mb,
            disk_size_gb: size_gb,
            disk_quota_gb,
            ssh_user: rec.ssh_user.clone(),
            ip,
            vnc_url,
            isolate_audio: rec.isolate_audio,
            isolate_clipboard: rec.isolate_clipboard,
            running_mode: process.map(|(_, m)| m),
            running_pid: process.map(|(pid, _)| pid),
            detachable: process.is_some_and(|(pid, _)| crate::tart_window::detachable(pid, &rec.vm_name)),
            window_runtime: self.window_runner(rec).is_some(),
            desktop_mode: rec.desktop_mode,
            instance_key: self.instance_key(rec),
            snapshots: rec.snapshots.clone(),
            artifacts_dir: self
                .paths
                .cabin_artifacts(&rec.name)
                .to_string_lossy()
                .to_string(),
            preview_path,
            preview_id,
            preview_isolated: true,
            preview_unreadable,
        }
    }
}

pub fn resolve_base_image(
    vms: &[TartListItem],
    explicit: Option<&str>,
    preferred: &[String],
) -> Result<String> {
    if let Some(base) = explicit {
        if vms.iter().any(|v| v.name == base) {
            return Ok(base.to_string());
        }
        return Err(CabinError::BaseImageNotFound(base.to_string()));
    }
    for cand in preferred {
        if vms.iter().any(|v| v.name == *cand) {
            return Ok(cand.clone());
        }
    }
    // 兜底：选第一台非 cabin- 管理的本地镜像
    if let Some(any_local) = vms
        .iter()
        .find(|v| !v.name.starts_with("cabin-") && v.source.eq_ignore_ascii_case("local"))
    {
        return Ok(any_local.name.clone());
    }
    Err(CabinError::BaseImageNotFound(
        preferred
            .first()
            .cloned()
            .unwrap_or_else(|| "macos-base".into()),
    ))
}

fn command_ok(bin: &str, args: &[&str]) -> bool {
    Command::new(bin)
        .args(args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn which_exists(bin: &str) -> bool {
    Command::new("which")
        .arg(bin)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn probe_rfb_banner(ip: &str, timeout: Duration) -> bool {
    use std::io::Read;
    use std::net::{SocketAddr, TcpStream};
    let Ok(addr) = format!("{ip}:5900").parse::<SocketAddr>() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let mut buf = [0u8; 4];
    matches!(stream.read_exact(&mut buf), Ok(()) if &buf == b"RFB ")
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn pause_pixel_read(path: &Path) {
        let hold = path.with_extension("hold");
        if hold.exists() {
            std::fs::write(path.with_extension("reading"), b"").unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while hold.exists() && Instant::now() < deadline { thread::sleep(Duration::from_millis(10)); }
        }
    }

    #[test]
    fn desktop_lifecycle_does_not_wait_for_pixel_reads() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("cabin-pixel-test-{}", std::process::id()));
        let paths = CabinPaths::from_root(dir.clone());
        paths.ensure_dirs().unwrap();
        let tart = dir.join("tart");
        fs::write(&tart, "#!/bin/sh\ncase $1 in list) echo '[]';; stop) rm \"${0%/*}/$2\";; run) for arg; do :; done; touch \"${0%/*}/$arg\";; get) if [ -f \"${0%/*}/$2\" ]; then echo '{\"Running\":true}'; else echo '{}'; fi;; esac\n").unwrap();
        fs::set_permissions(&tart, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(paths.config_file(), serde_json::json!({"tart_bin":tart}).to_string()).unwrap();
        let manager = Arc::new(CabinManager::open_with_paths(paths.clone()).unwrap()
            .with_proxy_inspector(Arc::new(|| crate::proxy_guard::build_snapshot(None, None, false, vec![]))));
        let original_home = std::env::var_os("TART_HOME");
        std::env::set_var("TART_HOME", &dir);
        let mut reg = Registry::load(&paths).unwrap();
        for name in ["one", "two"] {
            let vm = cabin_vm_name(name);
            fs::create_dir_all(dir.join("vms").join(&vm)).unwrap();
            fs::write(paths.cabin_log(name), b"").unwrap();
            reg.cabins.insert(name.into(), serde_json::from_value(serde_json::json!({"name":name,"vm_name":vm,"blueprint":"test","base_image":"test","cpu":2,"memory_mb":4096,"ssh_user":"admin","created_at":1})).unwrap());
        }
        reg.save(&paths).unwrap();
        fs::write(dir.join("cabin-one"), b"").unwrap();
        let png = paths.cabin_preview("one");
        let pixels = include_bytes!("../../../desktop/src-tauri/icons/128x128.png");
        fs::write(&png, pixels).unwrap();
        let key = publication_key(&paths.preview_generation("one").unwrap().unwrap(), &png.metadata().unwrap());
        xattr::set(&png, PREVIEW_PUBLICATION, publication_tag(&key, 1, pixels).as_bytes()).unwrap();
        assert!(manager.desktop_overview().unwrap()[0].running);
        fs::write(png.with_extension("hold"), b"").unwrap();
        let reader = manager.clone();
        let pending = thread::spawn(move || reader.cached_preview("one"));
        for _ in 0..100 {
            if png.with_extension("reading").exists() { break; }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(png.with_extension("reading").exists());
        assert!(!manager.stop("one").unwrap().running && !pending.is_finished());
        manager.start("one", false, 0).unwrap();
        for _ in 0..100 {
            if dir.join("cabin-one").exists() { break; }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(manager.desktop_overview().unwrap()[0].running && !pending.is_finished());
        assert!(!manager.stop("one").unwrap().running);
        fs::write(dir.join("cabin-two"), b"").unwrap();
        let overview = manager.desktop_overview().unwrap();
        assert!(!overview[0].running && overview[1].running && !pending.is_finished());
        manager.delete("one").unwrap();
        assert_eq!(manager.desktop_overview().unwrap().len(), 1);
        assert!(!pending.is_finished());
        fs::remove_file(png.with_extension("hold")).unwrap();
        assert!(matches!(pending.join().unwrap(), Err(CabinError::InvalidArgument(_))));
        if let Some(home) = original_home { std::env::set_var("TART_HOME", home); } else { std::env::remove_var("TART_HOME"); }
        fs::remove_dir_all(dir).unwrap();
    }

    fn mk(name: &str, source: &str) -> TartListItem {
        TartListItem {
            name: name.into(),
            source: source.into(),
            state: "stopped".into(),
            running: false,
            disk_gb: 50,
            size_gb: 36,
        }
    }

    #[test]
    fn resolves_preferred_base_image() {
        let vms = vec![
            mk("flyagent-gold", "local"),
            mk("chatfly-e2e-gold", "local"),
            mk("cabin-demo", "local"),
        ];
        let got = resolve_base_image(
            &vms,
            None,
            &["chatfly-e2e-gold".into(), "flyagent-gold".into()],
        )
        .expect("resolve");
        assert_eq!(got, "chatfly-e2e-gold");
    }

    #[test]
    fn rejects_missing_explicit_base() {
        let vms = vec![mk("flyagent-gold", "local")];
        let err = resolve_base_image(&vms, Some("nonexistent"), &[]).unwrap_err();
        assert!(matches!(err, CabinError::BaseImageNotFound(_)));
    }
}
