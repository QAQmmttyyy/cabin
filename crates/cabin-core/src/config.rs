use crate::error::{CabinError, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// 宿主机 Cabin 全局目录（默认 ~/.cabin，可用 CABIN_HOME 覆盖）
#[derive(Debug, Clone)]
pub struct CabinPaths {
    pub root: PathBuf,
}

impl CabinPaths {
    pub fn resolve() -> Result<Self> {
        let root = if let Ok(v) = std::env::var("CABIN_HOME") {
            if !v.trim().is_empty() {
                PathBuf::from(v)
            } else {
                default_home_dir()?
            }
        } else {
            default_home_dir()?
        };
        Ok(Self { root })
    }

    pub fn from_root(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        fs::create_dir_all(&self.root)?;
        fs::create_dir_all(self.logs_dir())?;
        fs::create_dir_all(self.sockets_dir())?;
        fs::create_dir_all(self.artifacts_root())?;
        fs::create_dir_all(self.previews_dir())?;
        Ok(())
    }

    pub fn config_file(&self) -> PathBuf {
        self.root.join("config.json")
    }

    pub fn registry_file(&self) -> PathBuf {
        self.root.join("registry.json")
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }

    pub fn sockets_dir(&self) -> PathBuf {
        self.root.join("sockets")
    }

    pub fn ssh_control_socket(&self, name: &str) -> PathBuf {
        // Never reuse a ControlMaster opened before host verification existed.
        self.sockets_dir().join(format!("{name}.verified.sock"))
    }

    pub fn known_hosts(&self, name: &str) -> PathBuf {
        self.root.join("known_hosts").join(name)
    }

    pub fn events_log(&self) -> PathBuf {
        self.logs_dir().join("events.jsonl")
    }

    pub fn cabin_log(&self, name: &str) -> PathBuf {
        self.logs_dir().join(format!("{name}.log"))
    }

    pub fn proxy_guard_file(&self, name: &str) -> PathBuf {
        self.logs_dir().join(format!("{name}-proxy-guard.json"))
    }

    pub fn artifacts_root(&self) -> PathBuf {
        self.root.join("artifacts")
    }

    pub fn cabin_artifacts(&self, name: &str) -> PathBuf {
        self.artifacts_root().join(name)
    }

    pub(crate) fn tart_vms(&self) -> std::io::Result<PathBuf> {
        std::env::var_os("TART_HOME").map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".tart")))
            .map(|root| root.join("vms"))
            .ok_or_else(|| std::io::Error::other("无法定位 Tart 目录"))
    }

    pub fn previews_dir(&self) -> PathBuf {
        self.root.join("previews")
    }

    // Legacy deletion can leave a writable log behind. Require the actual
    // Tart VM directory as well; a rollback also replaces that directory.
    pub fn preview_generation(&self, name: &str) -> std::io::Result<Option<String>> {
        use std::os::unix::fs::MetadataExt;
        use std::io::{Error, ErrorKind};
        let metadata = |path: PathBuf| match path.symlink_metadata() {
            Ok(meta) => Ok(Some(meta)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        };
        let Some(vm) = metadata(self.tart_vms()?.join(cabin_vm_name(name)))? else { return Ok(None) };
        let Some(log) = metadata(self.cabin_log(name))? else { return Ok(None) };
        if !vm.is_dir() || !log.is_file() { return Ok(None); }
        let identity = |m: fs::Metadata| -> std::io::Result<String> {
            let birth = m.created()?.duration_since(UNIX_EPOCH).map_err(Error::other)?;
            Ok(format!("{}:{}:{}", m.dev(), m.ino(), birth.as_nanos()))
        };
        Ok(Some(format!("{}:{}", identity(vm)?, identity(log)?)))
    }

    // Never read the legacy SCP destinations, even on an existing cabin:
    // those writes carry no instance identity and can outlive a deletion.
    pub fn cabin_preview(&self, name: &str) -> PathBuf {
        self.previews_dir().join(format!(".managed-{name}.png"))
    }

    pub fn cabin_thumb(&self, name: &str) -> PathBuf {
        self.previews_dir().join(format!(".managed-{name}.jpg"))
    }
}

fn default_home_dir() -> Result<PathBuf> {
    let home = std::env::var("HOME")
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::NotFound, "HOME 环境变量未设置"))?;
    Ok(PathBuf::from(home).join(".cabin"))
}

/// 配方：定义不同研发/验收场景的默认资源与底座镜像偏好
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BlueprintSpec {
    pub id: String,
    pub description: String,
    pub default_cpu: u32,
    pub default_memory_mb: u32,
    /// 按优先级匹配本机已有的 Tart 黄金底座
    pub preferred_bases: Vec<String>,
    pub ssh_user: String,
    pub default_ssh_key: Option<String>,
}

pub(crate) fn ssh_identity_candidates(home: &Path) -> [PathBuf; 3] {
    [home.join(".ssh/chatfly_e2e_ed25519"), home.join(".cabin/id_ed25519"), home.join(".ssh/id_ed25519")]
}

pub fn builtin_blueprints() -> Vec<BlueprintSpec> {
    let default_key = CabinPaths::resolve().ok().and_then(|paths| {
        GlobalConfig::load(&paths).ok()?.effective_ssh_key(&paths)
    });
    blueprints_with_key(default_key)
}

pub(crate) fn blueprints_with_key(default_key: Option<String>) -> Vec<BlueprintSpec> {
    vec![
        BlueprintSpec {
            id: "macos-gui-audio".to_string(),
            description: "macOS 桌面 GUI & 音频隔离舱（含 BlackHole 2ch / TCC，适合桌面 App 研发与全真 E2E）".to_string(),
            default_cpu: 2,
            default_memory_mb: 4096,
            preferred_bases: vec![
                "chatfly-e2e-gold".to_string(),
                "flyagent-gold".to_string(),
                "ghcr.io/cirruslabs/macos-sequoia-base:latest".to_string(),
            ],
            ssh_user: "admin".to_string(),
            default_ssh_key: default_key.clone(),
        },
        BlueprintSpec {
            id: "macos-dev".to_string(),
            description: "macOS 通用独立研发舱（编译 + Agent 独立工位，硬件四隔离）".to_string(),
            default_cpu: 4,
            default_memory_mb: 6144,
            preferred_bases: vec![
                "flyagent-gold".to_string(),
                "chatfly-e2e-gold".to_string(),
                "ghcr.io/cirruslabs/macos-sequoia-base:latest".to_string(),
            ],
            ssh_user: "admin".to_string(),
            default_ssh_key: default_key,
        },
    ]
}

pub fn find_blueprint(id: &str) -> Option<BlueprintSpec> {
    builtin_blueprints().into_iter().find(|b| b.id == id)
}

/// 全局宿主机护栏配置（~/.cabin/config.json）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GlobalConfig {
    /// 同时允许运行的计算舱数量上限（macOS Apple 虚拟化硬限 2 台；16GB 宿主机默认 1 台防 OOM）
    pub max_active_cabins: usize,
    /// 可选自定义 tart 可执行文件路径
    pub tart_bin: Option<String>,
    /// 默认 SSH 私钥路径
    pub default_ssh_key: Option<String>,
}

impl Default for GlobalConfig {
    fn default() -> Self {
        let host_gb = detect_host_memory_gb().unwrap_or(16);
        let max_active = if host_gb >= 32 { 2 } else { 1 };
        Self {
            max_active_cabins: max_active,
            tart_bin: None,
            default_ssh_key: None,
        }
    }
}

impl GlobalConfig {
    // Never select another project's identity merely because it exists on this Mac.
    pub fn effective_ssh_key(&self, paths: &CabinPaths) -> Option<String> {
        self.default_ssh_key.clone().or_else(|| {
            let key = paths.root.join("id_ed25519");
            key.is_file().then(|| key.to_string_lossy().into_owned())
        })
    }

    pub fn load(paths: &CabinPaths) -> Result<Self> {
        let f = paths.config_file();
        if !f.try_exists()? && !f.is_symlink() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(f)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, paths: &CabinPaths) -> Result<()> {
        paths.ensure_dirs()?;
        atomic_write_json(&paths.config_file(), self)
    }
}

/// 单个计算舱的元数据记录
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CabinRecord {
    pub name: String,
    /// 对应 Tart VM 名称（形如 cabin-<name>）
    pub vm_name: String,
    pub blueprint: String,
    pub base_image: String,
    pub cpu: u32,
    pub memory_mb: u32,
    pub ssh_user: String,
    pub ssh_key: Option<String>,
    /// 舱内 ARD / VNC 登录密码（用于内嵌桌面免密直连，默认与 Tart macOS 镜像一致为 admin）
    #[serde(default = "default_vnc_password")]
    pub vnc_password: String,
    /// 硬件隔离设置：默认全隔离，不抢宿主机鼠键声剪贴板
    #[serde(default = "default_true")]
    pub isolate_audio: bool,
    #[serde(default = "default_true")]
    pub isolate_clipboard: bool,
    /// Manual desktop choices must never opt unattended CLI/MCP starts into sharing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop_mode: Option<crate::LaunchMode>,
    /// 可选只读/读写共享目录挂载（格式 "tag:/host/path[:ro]"）
    #[serde(default)]
    pub mounts: Vec<String>,
    pub project: Option<String>,
    pub created_at: u64,
    #[serde(default)]
    pub last_started_at: Option<u64>,
    #[serde(default)]
    pub daemon_pid: Option<u32>,
    #[serde(default)]
    pub snapshots: Vec<SnapshotRecord>,
}

fn default_true() -> bool {
    true
}

fn default_vnc_password() -> String {
    "admin".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotRecord {
    pub tag: String,
    pub vm_name: String,
    pub created_at: u64,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Registry {
    pub version: u32,
    pub cabins: BTreeMap<String, CabinRecord>,
}

impl Registry {
    // Serialise read-modify-write across GUI, CLI and MCP, including different cabins.
    pub(crate) fn for_update(paths: &CabinPaths) -> Result<(fs::File, Self)> {
        let lock = fs::File::open(&paths.root)?;
        lock.try_lock().map_err(|_| CabinError::InvalidArgument(
            "正在保存其他计算舱操作，请稍后重试。".into(),
        ))?;
        Ok((lock, Self::load(paths)?))
    }

    pub fn load(paths: &CabinPaths) -> Result<Self> {
        let f = paths.registry_file();
        if !f.exists() {
            return Ok(Self {
                version: 1,
                cabins: BTreeMap::new(),
            });
        }
        let raw = fs::read_to_string(f)?;
        let mut reg: Self = serde_json::from_str(&raw)?;
        if reg.version == 0 {
            reg.version = 1;
        }
        Ok(reg)
    }

    pub fn save(&self, paths: &CabinPaths) -> Result<()> {
        paths.ensure_dirs()?;
        atomic_write_json(&paths.registry_file(), self)
    }

    // Legacy snapshot names could also be legal cabin names, or refer to two
    // different (cabin, tag) pairs. Never mutate storage with ambiguous owners.
    pub(crate) fn storage_record(&self, name: &str) -> Result<&CabinRecord> {
        validate_name(name)?;
        let rec = self.cabins.get(name).ok_or_else(|| CabinError::NotFound(name.into()))?;
        let unique = |vm: &str| self.cabins.values().flat_map(|c| {
            std::iter::once(&c.vm_name).chain(c.snapshots.iter().map(|s| &s.vm_name))
        }).filter(|n| n.eq_ignore_ascii_case(vm)).count() == 1;
        if rec.name != name || rec.vm_name != cabin_vm_name(name) || !unique(&rec.vm_name) {
            return Err(CabinError::InvalidArgument("计算舱磁盘归属不明确，未修改磁盘。".into()));
        }
        for snap in &rec.snapshots {
            validate_name(&snap.tag)?;
            let legacy = snapshot_vm_name(&rec.name, &snap.tag);
            let versioned = snap.vm_name.strip_prefix(&legacy).and_then(|s| s.strip_prefix('.'))
                .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
            if !(snap.vm_name == legacy || versioned) || !unique(&snap.vm_name) {
                return Err(CabinError::InvalidArgument("快照磁盘归属不明确，未修改磁盘。请先核对计算舱与快照记录。".into()));
            }
        }
        Ok(rec)
    }
}

pub fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)?;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&tmp)?;
    if let Err(e) = file.write_all(&bytes).and_then(|_| fs::rename(&tmp, path)) {
        let _ = fs::remove_file(tmp);
        return Err(e.into());
    }
    Ok(())
}

pub fn validate_name(name: &str) -> Result<()> {
    if name.is_empty() || name.len() > 48 {
        return Err(CabinError::InvalidName(name.to_string()));
    }
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return Err(CabinError::InvalidName(name.to_string()));
    };
    if !first.is_ascii_alphanumeric() {
        return Err(CabinError::InvalidName(name.to_string()));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(CabinError::InvalidName(name.to_string()));
    }
    Ok(())
}

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn cabin_vm_name(name: &str) -> String {
    format!("cabin-{name}")
}

pub fn snapshot_vm_name(cabin: &str, tag: &str) -> String {
    format!("cabin-snap-{cabin}--{tag}")
}

pub fn detect_host_memory_gb() -> Option<u64> {
    let out = std::process::Command::new("sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let bytes: u64 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    Some(bytes / (1024 * 1024 * 1024))
}

pub fn detect_disk_free_gb(path: &Path) -> Option<u64> {
    let out = std::process::Command::new("df")
        .arg("-k")
        .arg(path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().nth(1)?;
    let avail_kb: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
    Some(avail_kb / (1024 * 1024))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_names_strictly() {
        assert!(validate_name("chatfly").is_ok());
        assert!(validate_name("chatfly-dev_01").is_ok());
        assert!(validate_name("").is_err());
        assert!(validate_name("-bad").is_err());
        assert!(validate_name("bad/name").is_err());
        assert!(validate_name("bad name").is_err());
        assert!(validate_name("bad;rm").is_err());
    }

    #[test]
    fn registry_roundtrip_atomic() {
        let dir = std::env::temp_dir().join(format!("cabin-test-reg-{}", now_unix()));
        let paths = CabinPaths::from_root(dir.clone());
        let mut reg = Registry::load(&paths).expect("load empty");
        reg.cabins.insert(
            "demo".into(),
            CabinRecord {
                name: "demo".into(),
                vm_name: cabin_vm_name("demo"),
                blueprint: "macos-dev".into(),
                base_image: "flyagent-gold".into(),
                cpu: 2,
                memory_mb: 4096,
                ssh_user: "admin".into(),
                ssh_key: None,
                vnc_password: "admin".into(),
                isolate_audio: true,
                isolate_clipboard: true,
                desktop_mode: None,
                mounts: vec![],
                project: Some("demo".into()),
                created_at: 1,
                last_started_at: None,
                daemon_pid: None,
                snapshots: vec![],
            },
        );
        reg.save(&paths).expect("save");
        let loaded = Registry::load(&paths).expect("reload");
        assert!(loaded.cabins.contains_key("demo"));
        assert_eq!(loaded.cabins["demo"].vm_name, "cabin-demo");
        let _ = fs::remove_dir_all(dir);
    }
}
