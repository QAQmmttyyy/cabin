use crate::error::{CabinError, Result};
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, OpenOptionsExt};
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
    pub known_hosts: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn drain_until(
    mut pipe: impl Read + std::os::fd::AsRawFd + Send + 'static,
    deadline: Instant,
    limit: Option<u64>,
    oversized: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> std::thread::JoinHandle<Vec<u8>> {
    use std::sync::atomic::Ordering;
    std::thread::spawn(move || {
        let mut fd = libc::pollfd { fd: pipe.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        let mut data = Vec::new();
        let mut block = [0; 16384];
        while Instant::now() < deadline && !oversized.load(Ordering::Acquire) {
            // Only this thread reads the pipe. POLLHUP may still carry final bytes.
            let ready = unsafe { libc::poll(&mut fd, 1, 50) };
            if ready == 0 || (ready < 0 && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted) { continue; }
            if ready < 0 { break; }
            let Ok(n) = pipe.read(&mut block) else { break };
            if n == 0 { break; }
            if limit.is_some_and(|max| (data.len() + n) as u64 > max) {
                oversized.store(true, Ordering::Release);
                return Vec::new();
            }
            data.extend_from_slice(&block[..n]);
        }
        data
    })
}

// OpenSSH parses each -o value again, even when passed without a shell.
fn config_path(path: &Path) -> Result<String> {
    let path = path.to_str().ok_or_else(|| CabinError::InvalidArgument("SSH 路径不是有效文本".into()))?;
    if path.contains(['\n', '\r', '"', '\\']) || path.contains("${") {
        return Err(CabinError::InvalidArgument("SSH 路径包含不能安全传递的字符".into()));
    }
    Ok(format!("\"{}\"", path.replace('%', "%%")))
}

fn check_identity(code: Option<i32>, stderr: &str) -> Result<()> {
    if code == Some(255) && (stderr.contains("Host key verification failed") || stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED")) {
        return Err(CabinError::HostIdentity);
    }
    Ok(())
}

impl SshTarget {
    // A first contact records only the public host key. No credentials, agent,
    // payload or forwarding until a strict second connection verifies the pin.
    fn ensure_pin(&self) -> Result<Vec<u8>> {
        let pin = &self.known_hosts;
        let dir = pin.parent().ok_or(CabinError::HostIdentity)?;
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        if !dir.symlink_metadata()?.is_dir() { return Err(CabinError::HostIdentity); }
        let read_pin = || {
            let meta = pin.symlink_metadata()?;
            if !meta.is_file() || meta.len() > 16384 { return Err(CabinError::HostIdentity); }
            let bytes = fs::read(pin)?;
            if !bytes.starts_with(b"cabin ") { return Err(CabinError::HostIdentity); }
            Ok(bytes)
        };
        match pin.symlink_metadata() {
            Ok(_) => return read_pin(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        let tmp = pin.with_extension(format!("{}.{nonce}.tmp", std::process::id()));
        let path = config_path(&tmp)?;
        fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        let result = (|| {
            // A server normally refuses 'none' authentication after key exchange.
            let mut child = Command::new("ssh").args(["-F", "/dev/null", "-S", "none", "-o", "BatchMode=yes",
                "-o", "ConnectTimeout=3", "-o", "PreferredAuthentications=none", "-o", "IdentityAgent=none",
                "-o", "HostKeyAlias=cabin", "-o", "GlobalKnownHostsFile=none", "-o", "StrictHostKeyChecking=accept-new",
                "-o", &format!("UserKnownHostsFile={path}"), &format!("{}@{}", self.user, self.host), "true"])
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
            let deadline = Instant::now() + Duration::from_secs(5);
            while child.try_wait()?.is_none() {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CabinError::HostUnavailable);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            if !fs::read(&tmp)?.starts_with(b"cabin ") { return Err(CabinError::HostUnavailable); }
            // Publish once, never replace a concurrent winner. Both callers
            // subsequently verify against the same file, not their own sample.
            match fs::hard_link(&tmp, pin) {
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                other => other?,
            }
            read_pin()
        })();
        let _ = fs::remove_file(tmp);
        result
    }

    pub(crate) fn base_args(&self, connect_timeout_secs: u64, allow_multiplex: bool) -> Result<Vec<String>> {
        if self.user.is_empty() || self.user.starts_with('-') || self.user.contains(['@', ':', '\n', '\r']) || self.host.parse::<std::net::IpAddr>().is_err() {
            return Err(CabinError::InvalidArgument("请检查计算舱登录账号和地址。".into()));
        }
        let pin = self.ensure_pin()?;
        let mut args = vec![
            "-F".into(), "/dev/null".into(),
            "-o".into(), "StrictHostKeyChecking=yes".into(),
            "-o".into(), "HostKeyAlias=cabin".into(),
            "-o".into(), "GlobalKnownHostsFile=none".into(),
            "-o".into(), "UpdateHostKeys=no".into(),
            "-o".into(), format!("UserKnownHostsFile={}", config_path(&self.known_hosts)?),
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
            if let Some(base) = &self.control_path {
                use sha2::{Digest, Sha256};
                // A multiplexed session bypasses the SSH handshake. Bind the
                // socket to the verified key, destination and login identity.
                let digest = Sha256::new().chain_update(pin).chain_update(format!("{}@{}:{:?}", self.user, self.host, self.key)).finalize();
                let mut prefix = [0u8; 8];
                prefix.copy_from_slice(&digest[..8]);
                let id = u64::from_be_bytes(prefix);
                let cp = base.with_extension(format!("{id:016x}.sock"));
                // Leave room for OpenSSH's temporary suffix on Darwin.
                if cp.as_os_str().len() < 85 {
                    args.extend(["-o".into(), "ControlMaster=auto".into(),
                        "-o".into(), format!("ControlPath={}", config_path(&cp)?),
                        "-o".into(), "ControlPersist=600".into()]);
                }
            }
        }
        if self.forward_agent {
            args.push("-A".into());
        }
        args.extend(["-o".into(), "IdentitiesOnly=yes".into()]);
        if let Some(k) = &self.key {
            if !Path::new(k).is_file() { return Err(CabinError::InvalidArgument("指定的连接密钥不存在，请检查路径。".into())); }
            args.extend(["-i".into(), k.clone()]);
        } else {
            args.extend(["-o".into(), "IdentityFile=none".into()]);
        }
        Ok(args)
    }

    pub(crate) fn probe(&self) -> Result<bool> {
        let out = Command::new("ssh").args(self.base_args(3, false)?)
            .arg(format!("{}@{}", self.user, self.host)).arg("true").output()?;
        check_identity(out.status.code(), &String::from_utf8_lossy(&out.stderr))?;
        Ok(out.status.success())
    }

    pub(crate) fn terminal_command(&self) -> Result<String> {
        let mut args = self.base_args(8, false)?;
        args.push(format!("{}@{}", self.user, self.host));
        Ok(format!("/usr/bin/ssh {}", args.iter().map(|s| shell_quote(s)).collect::<Vec<_>>().join(" ")))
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
        self.exec_bounded(shell_cmd, cwd, timeout_secs, None, None, true)
    }

    /// Feed sudo via a private pipe, never via a host or guest process argument.
    pub(crate) fn exec_with_password(&self, shell_cmd: &str, password: &str) -> Result<ExecOutput> {
        if password.len() > 1024 || password.contains(['\n', '\r', '\0']) {
            return Err(CabinError::InvalidArgument("无法使用当前登录凭据".into()));
        }
        self.exec_bounded(shell_cmd, None, Some(30), None, Some(password), false)
    }

    pub(crate) fn verify_login(&self) -> Result<()> {
        if !self.key.as_deref().is_some_and(|k| Path::new(k).is_file()) {
            return Err(CabinError::InvalidArgument("未找到本舱的登录密钥，请检查密钥配置。".into()));
        }
        // No existing master or guest proxy setup can satisfy this check.
        let result = self.exec_bounded("/usr/bin/id -un", None, Some(10), Some(4096), None, false)?;
        match result.exit_code {
            0 if result.stdout.trim() == self.user => Ok(()),
            255 if result.stderr.contains("Permission denied") =>
                Err(CabinError::Login("登录被拒绝。请检查账号是否允许远程登录，并核对已授权的公钥。")),
            255 | 124 => Err(CabinError::Login("未能建立连接。请检查远程登录和网络后重试。")),
            _ => Err(CabinError::Login("未能核实登录账号，请检查舱内账号和终端启动脚本。")),
        }
    }

    fn exec_bounded(
        &self,
        shell_cmd: &str,
        cwd: Option<&str>,
        timeout_secs: Option<u64>,
        capture_limit: Option<u64>,
        password: Option<&str>,
        load_env: bool,
    ) -> Result<ExecOutput> {
        let direct = capture_limit.is_some() || password.is_some();
        let mut args = self.base_args(8, !direct)?;
        if direct {
            args.extend(["-S".into(), "none".into(), "-o".into(), "ControlMaster=no".into()]);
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
        if !load_env {
            args.push(shell_cmd.to_string());
        } else {
            args.push(wrapped);
        }

        let Some(limit_secs) = timeout_secs else {
            let out = Command::new("ssh").args(&args).output()?;
            check_identity(out.status.code(), &String::from_utf8_lossy(&out.stderr))?;
            return Ok(ExecOutput {
                exit_code: out.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&out.stdout).to_string(),
                stderr: String::from_utf8_lossy(&out.stderr).to_string(),
            });
        };

        let deadline = Instant::now().checked_add(Duration::from_secs(limit_secs.max(1)))
            .ok_or_else(|| CabinError::InvalidArgument("超时时间过长".into()))?;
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
        let mut timed_out = false;

        // 并发抽取 stdout/stderr 避免大输出塞满管道死锁
        let oversized = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        // The multiplex master can retain both write descriptors after the SSH
        // passenger dies. Bound the readers too, without closing other sessions.
        let stdout_handle = child.stdout.take().map(|r| drain_until(r, deadline, capture_limit, oversized.clone()));
        let stderr_handle = child.stderr.take().map(|r| drain_until(r, deadline, capture_limit.map(|_| 65536), oversized.clone()));

        let status = loop {
            if Instant::now() >= deadline || oversized.load(std::sync::atomic::Ordering::Acquire) {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            if let Some(st) = child.try_wait()? {
                break Some(st);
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
            if !load_env { return Err(CabinError::Login("登录返回内容异常，未能确认账号。")); }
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

        let code = status.and_then(|s| s.code());
        check_identity(code, &stderr)?;
        Ok(ExecOutput {
            exit_code: code.unwrap_or(-1),
            stdout,
            stderr,
        })
    }

    pub fn push(&self, local_path: &Path, remote_path: &str) -> Result<()> {
        let mut args = self.base_args(8, true)?;
        args.extend(["-r".into(), "--".into()]);
        args.push(local_path.to_string_lossy().to_string());
        args.push(format!("{}@{}:{}", self.user, self.host, remote_path));

        let out = Command::new("scp").args(&args).output()?;
        if !out.status.success() {
            check_identity(out.status.code(), &String::from_utf8_lossy(&out.stderr))?;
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
        let mut args = self.base_args(8, true)?;
        args.extend(["-r".into(), "--".into()]);
        args.push(format!("{}@{}:{}", self.user, self.host, remote_path));
        args.push(local_path.to_string_lossy().to_string());

        let out = Command::new("scp").args(&args).output()?;
        if !out.status.success() {
            check_identity(out.status.code(), &String::from_utf8_lossy(&out.stderr))?;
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
        let res = self.exec_bounded(&cmd, None, Some(30), Some(max_encoded as u64), None, true)?;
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
pub fn close_control_master(base: &Path) {
    let Some(parent) = base.parent() else { return };
    let Ok(entries) = parent.read_dir() else { return };
    let prefix = base.with_extension("");
    for entry in entries.flatten() {
        let control_path = entry.path();
        if !entry.file_type().is_ok_and(|t| t.is_socket()) || control_path.extension().is_none_or(|s| s != "sock")
            || control_path.with_extension("").with_extension("") != prefix { continue; }
        let _ = Command::new("ssh")
            .args([
                "-F", "/dev/null", "-S",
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
    fn retained_writer_cannot_extend_deadline() {
        let (reader, mut writer) = std::os::unix::net::UnixStream::pair().unwrap();
        writer.write_all(b"partial").unwrap();
        let start = Instant::now();
        let handle = drain_until(reader, start + Duration::from_millis(120), None, Default::default());
        for _ in 0..100 {
            if handle.is_finished() { break; }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(handle.is_finished(), "reader waited for a live master to close its descriptor");
        assert_eq!(handle.join().unwrap(), b"partial");
        assert!(start.elapsed() >= Duration::from_millis(120));
        drop(writer);
    }

    #[test]
    fn terminal_uses_strict_host_and_explicit_key() {
        let dir = std::env::temp_dir().join(format!("cabin-ssh-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pin = dir.join("guest");
        fs::write(&pin, "cabin ssh-ed25519 fixture").unwrap();
        let key = dir.join("my key");
        fs::write(&key, b"fixture").unwrap();
        let target = SshTarget {
            user: "admin".into(), host: "192.0.2.1".into(), key: Some(key.display().to_string()),
            known_hosts: pin, forward_agent: false, control_path: Some(dir.join("unused.sock")),
        };
        let command = target.terminal_command().unwrap();
        for flag in ["StrictHostKeyChecking=yes", "UserKnownHostsFile=", "IdentitiesOnly=yes", "'-F' '/dev/null'", "my key'", "admin@192.0.2.1"] {
            assert!(command.contains(flag), "{flag}");
        }
        assert!(!command.contains("ControlPath") && !command.contains("'-A'"));
        fs::remove_file(key).unwrap();
        assert!(target.terminal_command().is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shell_quote_handles_special_chars() {
        assert_eq!(shell_quote("hello world"), "'hello world'");
        assert_eq!(shell_quote("it's ok"), "'it'\"'\"'s ok'");
    }
}
