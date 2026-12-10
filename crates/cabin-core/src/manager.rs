use crate::config::{
    builtin_blueprints, cabin_vm_name, find_blueprint, now_unix, snapshot_vm_name, validate_name,
    BlueprintSpec, CabinPaths, CabinRecord, GlobalConfig, Registry, SnapshotRecord,
};
use crate::error::{CabinError, Result};
use crate::ssh::{shell_quote, ExecOutput, SshTarget};
use crate::tart::{StartOptions, TartDriver, TartListItem};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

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
    pub ip: Option<String>,
    pub vnc_url: Option<String>,
    pub isolate_audio: bool,
    pub isolate_clipboard: bool,
    pub snapshots: Vec<SnapshotRecord>,
    pub artifacts_dir: String,
    pub preview_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DoctorReport {
    pub cabin_home: String,
    pub tart_bin: String,
    pub tart_version: String,
    pub max_active_cabins: usize,
    pub running_vms: Vec<String>,
    pub available_bases: Vec<String>,
    pub registered_cabins: usize,
}

pub struct CabinManager {
    pub paths: CabinPaths,
    pub config: GlobalConfig,
    pub tart: TartDriver,
}

impl CabinManager {
    pub fn open() -> Result<Self> {
        let paths = CabinPaths::resolve()?;
        Self::open_with_paths(paths)
    }

    pub fn open_with_paths(paths: CabinPaths) -> Result<Self> {
        paths.ensure_dirs()?;
        let config = GlobalConfig::load(&paths)?;
        let tart = TartDriver::resolve(config.tart_bin.as_deref())?;
        Ok(Self {
            paths,
            config,
            tart,
        })
    }

    pub fn blueprints(&self) -> Vec<BlueprintSpec> {
        builtin_blueprints()
    }

    pub fn doctor(&self) -> Result<DoctorReport> {
        let vms = self.tart.list()?;
        let reg = Registry::load(&self.paths)?;
        let running_vms = vms
            .iter()
            .filter(|v| v.running)
            .map(|v| v.name.clone())
            .collect();
        let available_bases = vms
            .iter()
            .filter(|v| !v.name.starts_with("cabin-"))
            .map(|v| v.name.clone())
            .collect();
        Ok(DoctorReport {
            cabin_home: self.paths.root.to_string_lossy().to_string(),
            tart_bin: self.tart.bin_path().to_string_lossy().to_string(),
            tart_version: self.tart.version()?,
            max_active_cabins: self.config.max_active_cabins,
            running_vms,
            available_bases,
            registered_cabins: reg.cabins.len(),
        })
    }

    pub fn create(&self, req: CreateCabinRequest) -> Result<CabinStatus> {
        validate_name(&req.name)?;
        let mut reg = Registry::load(&self.paths)?;
        if reg.cabins.contains_key(&req.name) {
            return Err(CabinError::AlreadyExists(req.name));
        }

        let bp = find_blueprint(&req.blueprint).unwrap_or(BlueprintSpec {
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
        if vms.iter().any(|v| v.name == vm_name) {
            return Err(CabinError::AlreadyExists(req.name));
        }

        let cpu = req.cpu.unwrap_or(bp.default_cpu);
        let memory_mb = req.memory_mb.unwrap_or(bp.default_memory_mb);

        self.tart.clone_vm(&base_image, &vm_name)?;
        self.tart.set_resources(&vm_name, cpu, memory_mb)?;
        std::fs::create_dir_all(self.paths.cabin_artifacts(&req.name))?;

        let ssh_key = req
            .ssh_key
            .or_else(|| self.config.default_ssh_key.clone())
            .or(bp.default_ssh_key)
            .filter(|p| Path::new(p).exists());

        let rec = CabinRecord {
            name: req.name.clone(),
            vm_name,
            blueprint: bp.id,
            base_image,
            cpu,
            memory_mb,
            ssh_user: req.ssh_user.unwrap_or(bp.ssh_user),
            ssh_key,
            isolate_audio: req.isolate_audio,
            isolate_clipboard: req.isolate_clipboard,
            mounts: req.mounts,
            project: req.project,
            created_at: now_unix(),
            last_started_at: None,
            daemon_pid: None,
            snapshots: vec![],
        };

        reg.cabins.insert(req.name.clone(), rec);
        reg.save(&self.paths)?;
        self.status(&req.name)
    }

    pub fn list(&self) -> Result<Vec<CabinStatus>> {
        let reg = Registry::load(&self.paths)?;
        let vms = self.tart.list()?;
        let mut out = Vec::with_capacity(reg.cabins.len());
        for rec in reg.cabins.values() {
            out.push(self.build_status(rec, Some(&vms)));
        }
        Ok(out)
    }

    pub fn status(&self, name: &str) -> Result<CabinStatus> {
        let reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;
        Ok(self.build_status(rec, None))
    }

    /// 启动计算舱（默认硬件四隔离 + 宿主机活跃配额守卫；auto_switch=true 时自动停掉旧舱再拉起）
    pub fn start(&self, name: &str, auto_switch: bool, wait_ssh_secs: u64) -> Result<CabinStatus> {
        let mut reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

        let vms = self.tart.list()?;
        let already_running = vms.iter().any(|v| v.name == rec.vm_name && v.running);
        if !already_running {
            let other_running: Vec<String> = vms
                .iter()
                .filter(|v| v.running && v.name != rec.vm_name)
                .map(|v| v.name.clone())
                .collect();

            if other_running.len() >= self.config.max_active_cabins {
                if auto_switch {
                    for other_vm in &other_running {
                        let _ = self.tart.stop(other_vm);
                    }
                    // 等旧 VM 优雅释放内存与锁
                    thread::sleep(Duration::from_secs(2));
                } else {
                    return Err(CabinError::ActiveLimitReached {
                        active: other_running.len(),
                        limit: self.config.max_active_cabins,
                        running: other_running.join(", "),
                    });
                }
            }

            let pid = self.tart.spawn_isolated(
                &rec.vm_name,
                &StartOptions {
                    isolate_audio: rec.isolate_audio,
                    isolate_clipboard: rec.isolate_clipboard,
                    mounts: rec.mounts.clone(),
                    log_file: self.paths.cabin_log(&rec.name),
                },
            )?;

            if let Some(entry) = reg.cabins.get_mut(name) {
                entry.daemon_pid = Some(pid);
                entry.last_started_at = Some(now_unix());
            }
            reg.save(&self.paths)?;
        }

        if wait_ssh_secs > 0 {
            self.wait_ready(&rec, Duration::from_secs(wait_ssh_secs))?;
        }
        self.status(name)
    }

    pub fn stop(&self, name: &str) -> Result<CabinStatus> {
        let mut reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

        if let Ok(info) = self.tart.get(&rec.vm_name) {
            if info.running {
                self.tart.stop(&rec.vm_name)?;
            }
        }
        if let Some(entry) = reg.cabins.get_mut(name) {
            entry.daemon_pid = None;
        }
        reg.save(&self.paths)?;
        self.status(name)
    }

    /// 秒级 APFS 快照（若正在运行先短停确保文件系统一致性，再按原状态恢复）
    pub fn snapshot(&self, name: &str, tag: &str, note: Option<String>) -> Result<SnapshotRecord> {
        validate_name(tag)?;
        let mut reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

        let snap_vm = snapshot_vm_name(name, tag);
        if self.tart.exists(&snap_vm)? {
            self.tart.delete(&snap_vm)?;
        }

        let was_running = self
            .tart
            .get(&rec.vm_name)
            .map(|i| i.running)
            .unwrap_or(false);
        if was_running {
            self.tart.stop(&rec.vm_name)?;
            thread::sleep(Duration::from_secs(1));
        }

        self.tart.clone_vm(&rec.vm_name, &snap_vm)?;

        let snap = SnapshotRecord {
            tag: tag.to_string(),
            vm_name: snap_vm,
            created_at: now_unix(),
            note,
        };
        if let Some(entry) = reg.cabins.get_mut(name) {
            entry.snapshots.retain(|s| s.tag != tag);
            entry.snapshots.push(snap.clone());
        }
        reg.save(&self.paths)?;

        if was_running {
            let _ = self.start(name, false, 60)?;
        }
        Ok(snap)
    }

    /// 秒级回滚到指定快照（先克隆校验再切换，绝不裸删原舱）
    pub fn rollback(&self, name: &str, tag: &str) -> Result<CabinStatus> {
        let mut reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .get(name)
            .cloned()
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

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

        if self
            .tart
            .get(&rec.vm_name)
            .map(|i| i.running)
            .unwrap_or(false)
        {
            self.tart.stop(&rec.vm_name)?;
            thread::sleep(Duration::from_secs(1));
        }

        let tmp_vm = format!("{}-rollback-{}", rec.vm_name, now_unix());
        self.tart.clone_vm(&snap.vm_name, &tmp_vm)?;
        self.tart.set_resources(&tmp_vm, rec.cpu, rec.memory_mb)?;

        if self.tart.exists(&rec.vm_name)? {
            self.tart.delete(&rec.vm_name)?;
        }
        self.tart.rename(&tmp_vm, &rec.vm_name)?;

        if let Some(entry) = reg.cabins.get_mut(name) {
            entry.daemon_pid = None;
        }
        reg.save(&self.paths)?;
        self.status(name)
    }

    pub fn delete(&self, name: &str) -> Result<()> {
        let mut reg = Registry::load(&self.paths)?;
        let rec = reg
            .cabins
            .remove(name)
            .ok_or_else(|| CabinError::NotFound(name.to_string()))?;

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
        let _ = std::fs::remove_file(self.paths.cabin_log(name));
        let _ = std::fs::remove_file(self.paths.cabin_preview(name));
        reg.save(&self.paths)?;
        Ok(())
    }

    pub fn exec(&self, name: &str, cmd: &str, forward_agent: bool) -> Result<ExecOutput> {
        let target = self.ssh_target(name, forward_agent)?;
        target.exec(cmd)
    }

    /// 给舱内 Agent（默认 `pi -p`）派活并返回结果
    pub fn dispatch(
        &self,
        name: &str,
        prompt: &str,
        workdir: Option<&str>,
        agent_cmd: Option<&str>,
    ) -> Result<ExecOutput> {
        let target = self.ssh_target(name, true)?;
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
        let target = self.ssh_target(name, false)?;
        let dest = out_path
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| self.paths.cabin_preview(name));
        target.capture_screen(&dest)?;
        Ok(dest)
    }

    /// 一键呼出 macOS 原生屏幕共享接管桌面（平时后台零干扰，想点两下随时进来）
    pub fn open_desktop(&self, name: &str) -> Result<String> {
        let st = self.status(name)?;
        let Some(url) = st.vnc_url else {
            return Err(CabinError::NotRunning(name.to_string()));
        };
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
        Ok(SshTarget {
            user: rec.ssh_user.clone(),
            host: ip,
            key: rec.ssh_key.clone(),
            forward_agent,
        })
    }

    fn wait_ready(&self, rec: &CabinRecord, timeout: Duration) -> Result<String> {
        let deadline = Instant::now() + timeout;
        let mut last_ip: Option<String> = None;
        while Instant::now() < deadline {
            if let Ok(Some(ip)) = self.tart.ip(&rec.vm_name) {
                last_ip = Some(ip.clone());
                let target = SshTarget {
                    user: rec.ssh_user.clone(),
                    host: ip.clone(),
                    key: rec.ssh_key.clone(),
                    forward_agent: false,
                };
                if target.probe() {
                    return Ok(ip);
                }
            }
            thread::sleep(Duration::from_secs(1));
        }
        let detail = last_ip
            .map(|ip| format!("{} (ip={ip})", rec.name))
            .unwrap_or_else(|| rec.name.clone());
        Err(CabinError::BootTimeout(detail))
    }

    fn build_status(&self, rec: &CabinRecord, cached_list: Option<&[TartListItem]>) -> CabinStatus {
        let (state, running, size_gb, cpu, memory_mb) = match self.tart.get(&rec.vm_name) {
            Ok(info) => (
                info.state,
                info.running,
                info.size_gb,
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
                            rec.cpu,
                            rec.memory_mb,
                        )
                    } else {
                        ("missing".into(), false, "0".into(), rec.cpu, rec.memory_mb)
                    }
                } else {
                    ("missing".into(), false, "0".into(), rec.cpu, rec.memory_mb)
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
        let preview = self.paths.cabin_preview(&rec.name);
        let preview_path = preview
            .exists()
            .then(|| preview.to_string_lossy().to_string());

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
            ip,
            vnc_url,
            isolate_audio: rec.isolate_audio,
            isolate_clipboard: rec.isolate_clipboard,
            snapshots: rec.snapshots.clone(),
            artifacts_dir: self
                .paths
                .cabin_artifacts(&rec.name)
                .to_string_lossy()
                .to_string(),
            preview_path,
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

#[cfg(test)]
mod tests {
    use super::*;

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
