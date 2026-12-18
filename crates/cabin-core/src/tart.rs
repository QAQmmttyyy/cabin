use crate::error::{CabinError, Result};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone)]
pub struct TartDriver {
    bin: PathBuf,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TartListItem {
    #[serde(rename = "Name")]
    pub name: String,
    #[serde(rename = "Source", default)]
    pub source: String,
    #[serde(rename = "State", default)]
    pub state: String,
    #[serde(rename = "Running", default)]
    pub running: bool,
    #[serde(rename = "Disk", default)]
    pub disk_gb: u64,
    #[serde(rename = "Size", default)]
    pub size_gb: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TartVmInfo {
    #[serde(rename = "CPU", default)]
    pub cpu: u32,
    #[serde(rename = "Memory", default)]
    pub memory_mb: u32,
    #[serde(rename = "Disk", default)]
    pub disk_gb: u64,
    #[serde(rename = "Size", default)]
    pub size_gb: String,
    #[serde(rename = "State", default)]
    pub state: String,
    #[serde(rename = "Running", default)]
    pub running: bool,
    #[serde(rename = "Display", default)]
    pub display: String,
    #[serde(rename = "OS", default)]
    pub os: String,
}

#[derive(Debug, Clone)]
pub struct StartOptions {
    pub mode: crate::LaunchMode,
    pub mounts: Vec<String>,
    pub log_file: PathBuf,
}

impl TartDriver {
    // Diagnostics must be able to report a missing or broken driver.
    pub(crate) fn discover(override_bin: Option<&str>) -> Self {
        Self::resolve(override_bin).unwrap_or_else(|_| Self { bin: override_bin.unwrap_or("tart").into() })
    }

    pub fn resolve(override_bin: Option<&str>) -> Result<Self> {
        if let Some(p) = override_bin {
            let driver = Self { bin: PathBuf::from(p) };
            driver.version()?;
            return Ok(driver);
        }
        let mut candidates = vec![PathBuf::from("tart")];
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(PathBuf::from(home).join(".local/bin/tart"));
        }
        candidates.push(PathBuf::from("/opt/homebrew/bin/tart"));
        candidates.push(PathBuf::from("/usr/local/bin/tart"));

        for cand in candidates {
            if cand.is_absolute() && !cand.exists() {
                continue;
            }
            if let Ok(out) = Command::new(&cand).arg("--version").output() {
                if out.status.success() {
                    return Ok(Self { bin: cand });
                }
            }
        }
        Err(CabinError::BinaryNotFound("tart".to_string()))
    }

    pub fn version(&self) -> Result<String> {
        let out = self.run_capture(&["--version"])?;
        Ok(out.trim().to_string())
    }

    pub fn list(&self) -> Result<Vec<TartListItem>> {
        let out = self.run_capture(&["list", "--format", "json"])?;
        if out.trim().is_empty() {
            return Ok(vec![]);
        }
        Ok(serde_json::from_str(&out)?)
    }

    pub fn get(&self, vm_name: &str) -> Result<TartVmInfo> {
        let out = self.run_capture(&["get", vm_name, "--format", "json"])?;
        Ok(serde_json::from_str(&out)?)
    }

    pub fn exists(&self, vm_name: &str) -> Result<bool> {
        let items = self.list()?;
        Ok(items.iter().any(|i| i.name == vm_name))
    }

    pub fn clone_vm(&self, src: &str, dst: &str) -> Result<()> {
        self.run_capture(&["clone", src, dst])?;
        Ok(())
    }

    pub fn set_resources(&self, vm_name: &str, cpu: u32, memory_mb: u32) -> Result<()> {
        let cpu_s = cpu.to_string();
        let mem_s = memory_mb.to_string();
        self.run_capture(&[
            "set",
            vm_name,
            "--cpu",
            &cpu_s,
            "--memory",
            &mem_s,
            "--display",
            "1440x900",
        ])?;
        Ok(())
    }

    /// 窗口模式与音频、剪贴板独立；始终禁用 USB 配件。
    pub fn spawn_isolated(&self, vm_name: &str, opts: &StartOptions, runner: Option<&Path>) -> Result<u32> {
        use std::os::unix::process::CommandExt;
        let mut args = opts.mode.flags();
        if runner.is_some() { args.push("--cabin-window".into()); }
        for m in &opts.mounts {
            args.push(format!("--dir={m}"));
        }
        args.push(vm_name.to_string());

        if let Some(parent) = opts.log_file.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let log_out = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&opts.log_file)?;
        let log_err = log_out.try_clone()?;

        let child = Command::new(runner.unwrap_or(&self.bin))
            .process_group(0)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_out))
            .stderr(Stdio::from(log_err))
            .spawn()?;

        Ok(crate::detach_child(child))
    }

    pub fn ip(&self, vm_name: &str) -> Result<Option<String>> {
        let out = Command::new(&self.bin).args(["ip", vm_name]).output()?;
        if !out.status.success() {
            return Ok(None);
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() {
            Ok(None)
        } else {
            Ok(Some(s))
        }
    }

    pub fn stop(&self, vm_name: &str) -> Result<()> {
        self.run_capture(&["stop", vm_name])?;
        Ok(())
    }

    pub fn delete(&self, vm_name: &str) -> Result<()> {
        self.run_capture(&["delete", vm_name])?;
        Ok(())
    }

    pub fn rename(&self, old_name: &str, new_name: &str) -> Result<()> {
        self.run_capture(&["rename", old_name, new_name])?;
        Ok(())
    }

    pub fn bin_path(&self) -> &Path {
        &self.bin
    }

    fn run_capture(&self, args: &[&str]) -> Result<String> {
        let mut command = Command::new(&self.bin);
        if args.first() == Some(&"clone") {
            // A failed clone must never reclaim other local VMs or snapshots.
            command.env("TART_NO_AUTO_PRUNE", "1");
        }
        let out = command.args(args).output().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                CabinError::BinaryNotFound(self.bin.display().to_string())
            } else {
                e.into()
            }
        })?;
        if !out.status.success() {
            return Err(CabinError::CommandFailed {
                cmd: format!("tart {}", args.join(" ")),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }
}
