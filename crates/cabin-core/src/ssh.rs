use crate::error::{CabinError, Result};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct SshTarget {
    pub user: String,
    pub host: String,
    pub key: Option<String>,
    /// 转发宿主机 SSH Agent（让舱内 git 拉取无需裸拷宿主机私钥）
    pub forward_agent: bool,
    /// SSH ControlMaster 复用套接字路径（将高频命令延迟从 ~400ms 降至 ~25ms）
    pub control_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl SshTarget {
    fn base_args(&self, connect_timeout_secs: u64, allow_multiplex: bool) -> Vec<String> {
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
            "-o".into(),
            "ServerAliveInterval=10".into(),
            "-o".into(),
            "ServerAliveCountMax=3".into(),
        ];
        if allow_multiplex && !self.forward_agent {
            if let Some(cp) = &self.control_path {
                if let Some(parent) = cp.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                args.push("-o".into());
                args.push("ControlMaster=auto".into());
                args.push("-o".into());
                args.push(format!("ControlPath={}", cp.display()));
                args.push("-o".into());
                args.push("ControlPersist=600".into());
            }
        }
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
        let mut args = self.base_args(3, true);
        args.push(format!("{}@{}", self.user, self.host));
        args.push("true".into());
        Command::new("ssh")
            .args(&args)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    pub fn exec(&self, shell_cmd: &str) -> Result<ExecOutput> {
        self.exec_with_options(shell_cmd, None, None)
    }

    /// 生产级命令执行：支持指定工作目录 `cwd` 与强制超时 `timeout_secs`（防止 Agent 挂死整个通信通道）
    pub fn exec_with_options(
        &self,
        shell_cmd: &str,
        cwd: Option<&str>,
        timeout_secs: Option<u64>,
    ) -> Result<ExecOutput> {
        let mut args = self.base_args(8, true);
        args.push(format!("{}@{}", self.user, self.host));

        let cd_prefix = match cwd {
            Some(dir) if !dir.trim().is_empty() => format!("cd {} && ", shell_quote(dir)),
            _ => String::new(),
        };
        // 统一加载常见 Homebrew / Cargo / Node PATH 及 Cabin 自动桥接的代理环境
        let wrapped = format!(
            "[ -f \"$HOME/.cabin_proxy.sh\" ] && source \"$HOME/.cabin_proxy.sh\"; export PATH=\"$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; {cd_prefix}{shell_cmd}"
        );
        args.push(wrapped);

        let Some(limit_secs) = timeout_secs else {
            let out = Command::new("ssh").args(&args).output()?;
            return Ok(ExecOutput {
                exit_code: out.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&out.stdout).to_string(),
                stderr: String::from_utf8_lossy(&out.stderr).to_string(),
            });
        };

        let mut child = Command::new("ssh")
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        let deadline = Instant::now() + Duration::from_secs(limit_secs.max(1));
        let mut timed_out = false;

        // 并发抽取 stdout/stderr 避免大输出塞满管道死锁
        let stdout_handle = child.stdout.take().map(|mut r| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = r.read_to_end(&mut buf);
                buf
            })
        });
        let stderr_handle = child.stderr.take().map(|mut r| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = r.read_to_end(&mut buf);
                buf
            })
        });

        let status = loop {
            if let Some(st) = child.try_wait()? {
                break Some(st);
            }
            if Instant::now() >= deadline {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            std::thread::sleep(Duration::from_millis(40));
        };

        let stdout = stdout_handle
            .and_then(|h| h.join().ok())
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .unwrap_or_default();
        let mut stderr = stderr_handle
            .and_then(|h| h.join().ok())
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .unwrap_or_default();

        if timed_out {
            if !stderr.is_empty() && !stderr.ends_with('\n') {
                stderr.push('\n');
            }
            stderr.push_str(&format!("命令执行超时（已超过 {limit_secs} 秒）"));
            return Ok(ExecOutput {
                exit_code: 124,
                stdout,
                stderr,
            });
        }

        Ok(ExecOutput {
            exit_code: status.and_then(|s| s.code()).unwrap_or(-1),
            stdout,
            stderr,
        })
    }

    pub fn push(&self, local_path: &Path, remote_path: &str) -> Result<()> {
        let mut args = self.base_args(8, true);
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
        let mut args = self.base_args(8, true);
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

    /// 轻量 JPEG 缩略图抓取（宽度压缩到 960px，~60KB，专供桌面监控 UI & MCP 视觉工具）
    pub fn capture_thumb(&self, local_jpg: &Path) -> Result<()> {
        let remote_tmp = "/tmp/cabin_thumb.jpg";
        let res = self.exec(&format!(
            "screencapture -x -t jpg {remote_tmp} && sips -Z 960 -s formatOptions 72 {remote_tmp} --out {remote_tmp} >/dev/null 2>&1"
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

/// 关闭指定计算舱的 SSH ControlMaster 复用进程并清理套接字文件
pub fn close_control_master(control_path: &Path) {
    if control_path.exists() {
        let _ = Command::new("ssh")
            .args([
                "-S",
                &control_path.to_string_lossy(),
                "-O",
                "exit",
                "localhost",
            ])
            .output();
        let _ = std::fs::remove_file(control_path);
    }
}

/// 安全单引号转义，供远程 POSIX shell 拼接参数
pub fn shell_quote(s: &str) -> String {
    let escaped = s.replace('\'', "'\"'\"'");
    format!("'{escaped}'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_quote_handles_special_chars() {
        assert_eq!(shell_quote("hello world"), "'hello world'");
        assert_eq!(shell_quote("it's ok"), "'it'\"'\"'s ok'");
    }
}
