//! Inspect the running Tart process, not the saved profile or a stale daemon PID.
use crate::{CabinError, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
#[cfg(target_os = "macos")]
use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchMode {
    pub native: bool,
    pub isolate_audio: bool,
    pub isolate_clipboard: bool,
}

impl LaunchMode {
    pub fn flags(self) -> Vec<String> {
        let mut args = vec!["run".into()];
        if !self.native {
            args.push("--no-graphics".into());
        }
        if self.isolate_audio {
            args.push("--no-audio".into());
        }
        if self.isolate_clipboard {
            args.push("--no-clipboard".into());
        }
        args.push("--no-usb-accessories".into());
        args
    }

    #[cfg(any(target_os = "macos", test))]
    fn from_args(args: &[&str], vm: &str) -> Option<Self> {
        let ["run", flags @ .., name] = args else {
            return None;
        };
        if *name != vm
            || !flags.iter().all(|f| {
                matches!(
                    *f,
                    "--no-graphics" | "--no-audio" | "--no-clipboard" | "--no-usb-accessories" | "--cabin-window"
                ) || f.starts_with("--dir=")
            })
        {
            return None;
        }
        Some(Self {
            native: !flags.contains(&"--no-graphics"),
            isolate_audio: flags.contains(&"--no-audio"),
            isolate_clipboard: flags.contains(&"--no-clipboard"),
        })
    }
}

#[cfg(target_os = "macos")]
fn process_mode(pid: i32, vm: &str) -> Option<(LaunchMode, bool)> {
    // KERN_PROCARGS2: argc, executable, zero padding, argv, then environment.
    // Never parse the environment or print any part of this buffer.
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut bytes = vec![0u8; 256 * 1024];
    let mut len = bytes.len();
    // SAFETY: both buffers live across sysctl; lengths are in ints and bytes respectively.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            bytes.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || len < 5 {
        return None;
    }
    let argc = u32::from_ne_bytes(bytes[..4].try_into().ok()?) as usize;
    let raw = &bytes[4..len];
    let end = raw.iter().position(|b| *b == 0)?;
    if !raw[..end].ends_with(b"/tart") || argc < 3 {
        return None;
    }
    let start = end + raw[end..].iter().position(|b| *b != 0)?;
    let args = raw[start..]
        .split(|b| *b == 0)
        .skip(1)
        .take(argc - 1)
        .map(std::str::from_utf8)
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    let managed = raw[..end].ends_with(b"/CabinRuntime.app/Contents/MacOS/tart");
    if managed != args.contains(&"--cabin-window") { return None; }
    Some((LaunchMode::from_args(&args, vm)?, managed))
}

#[cfg(target_os = "macos")]
pub fn running(vm: &str) -> Option<(i32, LaunchMode)> {
    let out = Command::new("/usr/bin/pgrep")
        .args(["-x", "tart"])
        .output()
        .ok()?;
    let mut found = std::str::from_utf8(&out.stdout)
        .ok()?
        .lines()
        .filter_map(|s| {
            let pid = s.parse().ok()?;
            Some((pid, process_mode(pid, vm)?.0))
        });
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

#[cfg(not(target_os = "macos"))]
pub fn running(_: &str) -> Option<(i32, LaunchMode)> {
    None
}

// NSRunningApplication.activate may return YES while Stage Manager still
// shows only a thumbnail. Target the front window and verify the foreground PID.
#[cfg(target_os = "macos")]
fn activate(pid: i32) -> bool {
    #[repr(C)]
    #[derive(Default)]
    struct ProcessSerialNumber {
        high: u32,
        low: u32,
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn GetProcessForPID(pid: i32, psn: *mut ProcessSerialNumber) -> i32;
        fn SetFrontProcessWithOptions(psn: *const ProcessSerialNumber, options: u32) -> i32;
        fn GetFrontProcess(psn: *mut ProcessSerialNumber) -> i32;
        fn GetProcessPID(psn: *const ProcessSerialNumber, pid: *mut i32) -> i32;
    }
    let mut target = ProcessSerialNumber::default();
    // SAFETY: the process serial numbers and pid_t live throughout each synchronous call.
    unsafe {
        if GetProcessForPID(pid, &mut target) != 0 || SetFrontProcessWithOptions(&target, 1) != 0 {
            return false;
        }
        for _ in 0..20 {
            let mut front = ProcessSerialNumber::default();
            let mut active = 0;
            if GetFrontProcess(&mut front) == 0
                && GetProcessPID(&front, &mut active) == 0
                && active == pid
            {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
    false
}

#[cfg(not(target_os = "macos"))]
fn activate(_: i32) -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn detachable(pid: i32, vm: &str) -> bool {
    process_mode(pid, vm).is_some_and(|(_, managed)| managed)
}

#[cfg(not(target_os = "macos"))]
pub fn detachable(_: i32, _: &str) -> bool { false }

pub(crate) fn owns_disk(dir: &Path, pid: i32) -> bool {
    use std::os::fd::AsRawFd;
    let Ok(config) = std::fs::File::open(dir.join("config.json")) else { return false };
    // Tart holds the whole-file POSIX write lock until the VM exits.
    unsafe {
        let mut lock: libc::flock = std::mem::zeroed();
        lock.l_type = libc::F_RDLCK;
        lock.l_whence = libc::SEEK_SET as i16;
        libc::fcntl(config.as_raw_fd(), libc::F_GETLK, &mut lock) == 0
            && lock.l_type == libc::F_WRLCK && lock.l_pid == pid
    }
}

#[cfg(target_os = "macos")]
fn request_window(dir: &Path, pid: i32) -> std::io::Result<()> {
    use std::io::{Error, Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::time::Duration;
    let mut stream = UnixStream::connect(dir.join("view.sock"))?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(1)))?;
    let fd = stream.as_raw_fd();
    let mut peer: libc::pid_t = 0;
    let mut len = std::mem::size_of_val(&peer) as libc::socklen_t;
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: These descriptors and writable buffers live across each call.
    unsafe {
        if libc::getpeereid(fd, &mut uid, &mut gid) != 0 || uid != libc::geteuid()
            || libc::getsockopt(fd, libc::SOL_LOCAL, libc::LOCAL_PEERPID,
                (&mut peer as *mut libc::pid_t).cast(), &mut len) != 0 || peer != pid
            || !owns_disk(dir, pid)
        {
            return Err(Error::other("计算舱实例已更换"));
        }
    }
    stream.write_all(b"O")?;
    let mut ack = [0];
    stream.read_exact(&mut ack)?;
    if ack != [1] { return Err(Error::other("桌面尚未就绪")); }
    Ok(())
}

pub fn focus(vm: &str, dir: &Path, expected_pid: Option<i32>) -> Result<()> {
    let Some((pid, mode)) = running(vm) else {
        return Err(CabinError::InvalidArgument(
            "找不到这个计算舱的窗口，请刷新后再试。".into(),
        ));
    };
    if expected_pid.is_some_and(|expected| expected != pid) {
        return Err(CabinError::InvalidArgument("计算舱已重新启动，请刷新后再接管。".into()));
    }
    #[cfg(target_os = "macos")]
    if detachable(pid, vm) {
        request_window(dir, pid).map_err(|e| CabinError::InvalidArgument(
            format!("暂时无法打开桌面，请稍后重试。计算舱未重启。({e})")
        ))?;
    } else if !mode.native {
        return Err(CabinError::InvalidArgument(
            "计算舱正在后台运行。请先保存工作，停止计算舱后选择「启动并接管」。".into(),
        ));
    }
    if !activate(pid) || running(vm) != Some((pid, mode)) {
        return Err(CabinError::InvalidArgument(
            "未能切换到计算舱，请在程序坞中点按计算舱窗口。".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    fn window_socket_requires_same_peer_and_vm_lock() {
        use std::io::{Read, Write};
        use std::os::fd::AsRawFd;
        use std::os::unix::net::UnixListener;
        use std::time::Duration;
        const KEY: &str = "CABIN_TEST_WINDOW_SOCKET";
        if let Some(dir) = std::env::var_os(KEY) {
            let dir = Path::new(&dir);
            let file = std::fs::File::create_new(dir.join("config.json")).unwrap();
            let server = UnixListener::bind(dir.join("view.sock")).unwrap();
            // SAFETY: alarm bounds a failed client; lock only the disposable file.
            unsafe { libc::alarm(8); }
            for step in 0..4 {
                let (mut stream, _) = server.accept().unwrap();
                let mut cmd = [0];
                if step < 2 {
                    assert_eq!(stream.read(&mut cmd).unwrap(), 0, "unverified peers must see no bytes");
                    if step == 0 {
                        unsafe { assert_eq!(libc::lockf(file.as_raw_fd(), libc::F_TLOCK, 0), 0); }
                        std::fs::write(dir.join("locked"), []).unwrap();
                    }
                } else {
                    stream.read_exact(&mut cmd).unwrap();
                    assert_eq!(&cmd, b"O");
                    stream.write_all(&[u8::from(step == 3)]).unwrap();
                }
            }
            return;
        }
        let dir = std::env::temp_dir().join(format!("cw-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap()).env(KEY, &dir)
            .arg("window_socket_requires_same_peer_and_vm_lock").spawn().unwrap();
        let pid = child.id() as i32;
        let wait = |path: &str| {
            for _ in 0..100 {
                if dir.join(path).exists() { return; }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("window fixture timeout: {path}");
        };
        wait("view.sock");
        assert!(request_window(&dir, pid).is_err());
        wait("locked");
        assert!(request_window(&dir, pid + 1).is_err());
        assert!(request_window(&dir, pid).is_err());
        request_window(&dir, pid).unwrap();
        assert!(child.wait().unwrap().success());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn native_flags_are_independent_and_vm_specific() {
        for mask in 0..8 {
            let mode = LaunchMode {
                native: mask & 1 != 0,
                isolate_audio: mask & 2 != 0,
                isolate_clipboard: mask & 4 != 0,
            };
            let flags = mode.flags();
            let mut args: Vec<_> = flags.iter().map(String::as_str).collect();
            assert!(args.contains(&"--no-usb-accessories"));
            assert!(!args.contains(&"--vnc"));
            args.extend(["--dir=inbox:/tmp/space --no-audio", "cabin-dev"]);
            assert_eq!(LaunchMode::from_args(&args, "cabin-dev"), Some(mode));
            assert_eq!(LaunchMode::from_args(&args, "cabin-dev2"), None);
            args.insert(1, "--cabin-window");
            assert_eq!(LaunchMode::from_args(&args, "cabin-dev"), Some(mode));
            assert_eq!(LaunchMode::from_args(&args, "cabin-dev2"), None);
        }
        assert_eq!(
            LaunchMode::from_args(&["run", "--vnc", "cabin-dev"], "cabin-dev"),
            None
        );
    }
}
