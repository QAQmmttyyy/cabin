use crate::error::{CabinError, Result};
use serde::Serialize;
use std::io::{Read, Write};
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
        self.exec_bounded(shell_cmd, cwd, timeout_secs, None, None)
    }

    /// Feed sudo via a private pipe, never via a host or guest process argument.
    pub(crate) fn exec_with_password(&self, shell_cmd: &str, password: &str) -> Result<ExecOutput> {
        if password.len() > 1024 || password.contains(['\n', '\r', '\0']) {
            return Err(CabinError::InvalidArgument("无法使用当前登录凭据".into()));
        }
        self.exec_bounded(shell_cmd, None, Some(30), None, Some(password))
    }

    fn exec_bounded(
        &self,
        shell_cmd: &str,
        cwd: Option<&str>,
        timeout_secs: Option<u64>,
        capture_limit: Option<u64>,
        password: Option<&str>,
    ) -> Result<ExecOutput> {
        let direct = capture_limit.is_some() || password.is_some();
        let mut args = self.base_args(8, !direct);
        if direct {
            // A name-scoped ControlMaster can outlive the Tart instance.
            // Use Tart's address directly: user HostName/ProxyJump rules must
            // not retarget a screenshot to a different guest.
            args.extend(["-F".into(), "/dev/null".into(), "-S".into(), "none".into(), "-o".into(), "ControlMaster=no".into()]);
        }
        args.push(format!("{}@{}", self.user, self.host));

        let cd_prefix = match cwd {
            Some(dir) if !dir.trim().is_empty() => format!("cd {} && ", shell_quote(dir)),
            _ => String::new(),
        };
        // 统一加载常见 Homebrew / Cargo / Node PATH 及 Cabin 自动桥接的代理环境
        let wrapped = format!(
            "[ -f \"$HOME/.cabin_proxy.sh\" ] && source \"$HOME/.cabin_proxy.sh\"; export PATH=\"$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; {cd_prefix}{shell_cmd}"
        );
        if password.is_some() {
            args.push(shell_cmd.to_string());
        } else {
            args.push(wrapped);
        }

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
            .stdin(if password.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        if let (Some(mut input), Some(password)) = (child.stdin.take(), password) {
            if let Err(e) = writeln!(input, "{password}") {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.into());
            }
        }
        let deadline = Instant::now() + Duration::from_secs(limit_secs.max(1));
        let mut timed_out = false;

        // 并发抽取 stdout/stderr 避免大输出塞满管道死锁
        let oversized = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let drain = |pipe: Box<dyn Read + Send>, limit: Option<u64>| {
            let exceeded = oversized.clone();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let max = limit.unwrap_or(u64::MAX);
                let _ = pipe.take(max.saturating_add(1)).read_to_end(&mut buf);
                if buf.len() as u64 > max {
                    exceeded.store(true, std::sync::atomic::Ordering::Release);
                    buf.clear();
                }
                buf
            })
        };
        let stdout_handle = child.stdout.take().map(|r| drain(Box::new(r), capture_limit));
        let stderr_handle = child.stderr.take().map(|r| drain(Box::new(r), capture_limit.map(|_| 65536)));

        let status = loop {
            if let Some(st) = child.try_wait()? {
                break Some(st);
            }
            if Instant::now() >= deadline || oversized.load(std::sync::atomic::Ordering::Acquire) {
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

        if oversized.load(std::sync::atomic::Ordering::Acquire) {
            return Err(CabinError::InvalidArgument("截图传输超过大小限制".into()));
        }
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

    /// Only the lock-owning parent publishes the image. SSH never gets a local
    /// destination, so even an orphaned transfer cannot update a recreated VM.
    pub(crate) fn capture(&self, thumbnail: bool) -> Result<Vec<u8>> {
        use base64::Engine;
        let capture = if thumbnail {
            r#"screencapture -x -t jpg "$img" && sips -Z 960 -s formatOptions 72 "$img" --out "$img" >/dev/null"#
        } else {
            r#"screencapture -x -t png "$img""#
        };
        let cmd = format!(r#"d=$(mktemp -d) || exit 1; img="$d/image.{}"; trap 'rm -f "$img"; rmdir "$d"' EXIT; {capture} && /usr/bin/base64 -i "$img""#, if thumbnail { "jpg" } else { "png" });
        // macOS base64 -i appends one LF even with line wrapping disabled.
        let max_encoded = Self::preview_limit(thumbnail).div_ceil(3) * 4 + 1;
        let res = self.exec_bounded(&cmd, None, Some(30), Some(max_encoded as u64), None)?;
        if res.exit_code != 0 {
            return Err(CabinError::CommandFailed {
                cmd: "screencapture (guest)".into(),
                code: Some(res.exit_code),
                stderr: res.stderr.trim().to_string(),
            });
        }
        let image = base64::engine::general_purpose::STANDARD.decode(res.stdout.trim())
            .map_err(|_| CabinError::InvalidArgument("截图传输失败".into()))?;
        Self::validate_preview(&image, thumbnail)?;
        Ok(image)
    }

    pub fn preview_limit(thumbnail: bool) -> usize {
        if thumbnail { 1536 << 10 } else { 9 << 20 }
    }

    pub fn validate_preview(image: &[u8], thumbnail: bool) -> Result<()> {
        if image.len() > Self::preview_limit(thumbnail) {
            return Err(CabinError::InvalidArgument("截图大小超限".into()));
        }
        let valid = if thumbnail {
            image.starts_with(b"\xff\xd8\xff") && image.ends_with(b"\xff\xd9")
        } else {
            image.starts_with(b"\x89PNG\r\n\x1a\n") && image.ends_with(b"IEND\xaeB`\x82")
        };
        if !valid { return Err(CabinError::InvalidArgument("舱内截图格式不完整".into())); }
        if thumbnail {
            // Standard image viewers conceal early scan termination with padded pixels.
            use zune_jpeg::zune_core::{bytestream::ZCursor, options::DecoderOptions};
            let options = DecoderOptions::default().set_strict_mode(true)
                .set_max_width(960).set_max_height(960);
            zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(image), options)
                .decode().map_err(|_| CabinError::InvalidArgument("缩略图数据不完整".into()))?;
            return Ok(());
        }
        // Check zlib's Adler-32 as well as the PNG chunk CRCs and consume IEND.
        let invalid = || CabinError::InvalidArgument("舱内 PNG 数据不完整".into());
        let mut decoder = png::Decoder::new(std::io::Cursor::new(image));
        decoder.ignore_checksums(false);
        let mut reader = decoder.read_info().map_err(|_| invalid())?;
        let info = reader.info();
        if info.width > 8192 || info.height > 8192 || info.animation_control.is_some() ||
            reader.output_buffer_size().is_none_or(|size| size > 64 << 20) {
            return Err(invalid());
        }
        let mut expected = 0u64;
        while let Some(row) = reader.next_interlaced_row().map_err(|_| invalid())? {
            expected += row.data().len() as u64 + 1; // per-pass scanline + filter byte
        }
        reader.finish().map_err(|_| invalid())?;
        // png can finish once the last pixel is available, before zlib has
        // reached its end marker. Require a complete stream across all IDATs.
        let mut chunks = &image[8..];
        let mut compressed = Vec::new();
        loop {
            let len = u32::from_be_bytes(chunks.first_chunk().copied().ok_or_else(invalid)?) as usize;
            let chunk = chunks.get(..len+12).ok_or_else(invalid)?;
            chunks = &chunks[chunk.len()..];
            match &chunk[4..8] {
                b"IDAT" => compressed.extend_from_slice(&chunk[8..8+len]),
                b"IEND" if len == 0 && chunks.is_empty() => break,
                b"IEND" => return Err(invalid()),
                _ => {}
            }
        }
        let mut zlib = flate2::Decompress::new(true);
        let mut buf = [0; 65536];
        loop {
            let before = (zlib.total_in(), zlib.total_out());
            let status = zlib.decompress(&compressed[before.0 as usize..], &mut buf, flate2::FlushDecompress::None)
                .map_err(|_| invalid())?;
            if zlib.total_out() > expected { return Err(invalid()); }
            if status == flate2::Status::StreamEnd { break; }
            if before == (zlib.total_in(), zlib.total_out()) { return Err(invalid()); }
        }
        if zlib.total_in() != compressed.len() as u64 || zlib.total_out() != expected { return Err(invalid()); }
        Ok(())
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
