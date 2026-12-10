use crate::error::{CabinError, Result};
use serde::Serialize;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone)]
pub struct SshTarget {
    pub user: String,
    pub host: String,
    pub key: Option<String>,
    /// 转发宿主机 SSH Agent（让舱内 git 拉取无需裸拷宿主机私钥）
    pub forward_agent: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl SshTarget {
    fn base_args(&self, connect_timeout_secs: u64) -> Vec<String> {
        let mut args = vec![
            "-o".into(),
            "StrictHostKeyChecking=no".into(),
            "-o".into(),
            "UserKnownHostsFile=/dev/null".into(),
            "-o".into(),
            "LogLevel=ERROR".into(),
            "-o".into(),
            "BatchMode=yes".into(),
            "-o".into(),
            format!("ConnectTimeout={connect_timeout_secs}"),
        ];
        if self.forward_agent {
            args.push("-A".into());
        }
        if let Some(k) = &self.key {
            if !k.trim().is_empty() {
                args.push("-i".into());
                args.push(k.clone());
            }
        }
        args
    }

    pub fn probe(&self) -> bool {
        let mut args = self.base_args(3);
        args.push(format!("{}@{}", self.user, self.host));
        args.push("true".into());
        Command::new("ssh")
            .args(&args)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    pub fn exec(&self, shell_cmd: &str) -> Result<ExecOutput> {
        let mut args = self.base_args(8);
        args.push(format!("{}@{}", self.user, self.host));
        // 统一加载常见 Homebrew / Cargo / Node PATH 及 Cabin 自动桥接的代理环境
        let wrapped = format!(
            "[ -f \"$HOME/.cabin_proxy.sh\" ] && source \"$HOME/.cabin_proxy.sh\"; export PATH=\"$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; {shell_cmd}"
        );
        args.push(wrapped);

        let out = Command::new("ssh").args(&args).output()?;
        Ok(ExecOutput {
            exit_code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        })
    }

    pub fn push(&self, local_path: &Path, remote_path: &str) -> Result<()> {
        let mut args = self.base_args(8);
        args.push("-r".into());
        args.push(local_path.to_string_lossy().to_string());
        args.push(format!("{}@{}:{}", self.user, self.host, remote_path));

        let out = Command::new("scp").args(&args).output()?;
        if !out.status.success() {
            return Err(CabinError::CommandFailed {
                cmd: format!("scp push -> {remote_path}"),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
            });
        }
        Ok(())
    }

    pub fn pull(&self, remote_path: &str, local_path: &Path) -> Result<()> {
        if let Some(parent) = local_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut args = self.base_args(8);
        args.push("-r".into());
        args.push(format!("{}@{}:{}", self.user, self.host, remote_path));
        args.push(local_path.to_string_lossy().to_string());

        let out = Command::new("scp").args(&args).output()?;
        if !out.status.success() {
            return Err(CabinError::CommandFailed {
                cmd: format!("scp pull <- {remote_path}"),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
            });
        }
        Ok(())
    }

    /// 零打扰抓取舱内桌面 PNG 截图（全分辨率，供 CLI / Agent 视觉排障）
    pub fn capture_screen(&self, local_png: &Path) -> Result<()> {
        let remote_tmp = "/tmp/cabin_preview.png";
        let res = self.exec(&format!("screencapture -x -t png {remote_tmp}"))?;
        if res.exit_code != 0 {
            return Err(CabinError::CommandFailed {
                cmd: "screencapture (guest)".into(),
                code: Some(res.exit_code),
                stderr: res.stderr.trim().to_string(),
            });
        }
        self.pull(remote_tmp, local_png)
    }

    /// 轻量 JPEG 缩略图抓取（宽度压缩到 960px，~60KB，专供桌面监控 UI 秒级刷新）
    pub fn capture_thumb(&self, local_jpg: &Path) -> Result<()> {
        let remote_tmp = "/tmp/cabin_thumb.jpg";
        let res = self.exec(&format!(
            "screencapture -x -t jpg {remote_tmp} && sips -Z 960 {remote_tmp} >/dev/null 2>&1"
        ))?;
        if res.exit_code != 0 {
            return Err(CabinError::CommandFailed {
                cmd: "screencapture thumb (guest)".into(),
                code: Some(res.exit_code),
                stderr: res.stderr.trim().to_string(),
            });
        }
        self.pull(remote_tmp, local_jpg)
    }
}

pub fn shell_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_quote_handles_special_chars() {
        assert_eq!(shell_quote("hello world"), "'hello world'");
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
        assert_eq!(shell_quote("$(rm -rf /)"), "'$(rm -rf /)'");
    }
}
