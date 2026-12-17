//! Inspect the running Tart process, not the saved profile or a stale daemon PID.
use crate::{CabinError, Result};
use serde::{Deserialize, Serialize};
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
                    "--no-graphics" | "--no-audio" | "--no-clipboard" | "--no-usb-accessories"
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
fn process_mode(pid: i32, vm: &str) -> Option<LaunchMode> {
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
    LaunchMode::from_args(&args, vm)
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
            Some((pid, process_mode(pid, vm)?))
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

pub fn focus(vm: &str) -> Result<()> {
    let Some((pid, mode)) = running(vm) else {
        return Err(CabinError::InvalidArgument(
            "找不到这个计算舱的窗口，请刷新后再试。".into(),
        ));
    };
    if !mode.native {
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
        }
        assert_eq!(
            LaunchMode::from_args(&["run", "--vnc", "cabin-dev"], "cabin-dev"),
            None
        );
    }
}
