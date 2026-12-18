//! Install only the matching, signed helper shipped inside this application.
use serde::Serialize;
use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;

const REQUIREMENT: &str = r#"-R=anchor apple generic and identifier "com.cabin.cli" and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#;
const CHANGED: &str = "命令行文件或签名已变化，请重新检查版本。";
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize, Debug, PartialEq)]
pub struct Build {
    version: String,
    hash: String,
}

#[derive(Serialize)]
pub struct Delivery {
    desktop: &'static str,
    installed: Option<Build>,
    previous: Option<Build>,
    bundled: Option<Build>,
    blocked: bool,
    stale: Option<usize>,
    entry: String,
    usable: bool,
}

fn signed_build(path: &Path) -> io::Result<Option<Build>> {
    let meta = match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    if !meta.is_file()
        || meta.nlink() != 1
        || meta.mode() & 0o6022 != 0
        || meta.mode() & 0o100 == 0
        || !Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", REQUIREMENT])
            .arg(path)
            .output()?
            .status
            .success()
    {
        return Err(io::Error::other(CHANGED));
    }
    let details = Command::new("/usr/bin/codesign")
        .args(["-d", "--verbose=4"])
        .arg(path)
        .output()?;
    let hash = String::from_utf8_lossy(&details.stderr)
        .lines()
        .find_map(|line| line.strip_prefix("CDHash="))
        .filter(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| io::Error::other(CHANGED))?
        .to_owned();
    let out = Command::new(path).arg("--version").output()?;
    let version = String::from_utf8_lossy(&out.stdout)
        .trim()
        .strip_prefix("cabin ")
        .filter(|v| out.status.success() && v.parse::<semver::Version>().is_ok())
        .ok_or_else(|| io::Error::other(CHANGED))?
        .to_owned();
    Ok(Some(Build { version, hash }))
}

// Inspect the running image, NOT the file now occupying its pathname.
fn stale_servers(path: &Path, hash: &str) -> Option<usize> {
    extern "C" {
        fn csops(pid: libc::pid_t, op: u32, data: *mut libc::c_void, size: usize) -> i32;
    }
    let user = unsafe { libc::getuid() }.to_string();
    let list = Command::new("/usr/bin/pgrep")
        .args(["-x", "-u", &user, "cabin"])
        .output()
        .ok()?;
    if list.status.code() == Some(1) {
        return Some(0);
    }
    if !list.status.success() {
        return None;
    }
    let direct = format!("{} mcp", path.display());
    let mut stale = 0;
    for pid in std::str::from_utf8(&list.stdout).ok()?.lines() {
        let args = Command::new("/bin/ps")
            .args(["-ww", "-p", pid, "-o", "command="])
            .output()
            .ok()?;
        if !args.status.success() || std::str::from_utf8(&args.stdout).ok()?.trim() != direct {
            continue;
        }
        let mut bytes = [0u8; 20];
        // SAFETY: CS_OPS_CDHASH writes one 20-byte code directory hash into this live buffer.
        if unsafe { csops(pid.parse().ok()?, 5, bytes.as_mut_ptr().cast(), bytes.len()) } != 0 {
            return None;
        }
        let live: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        stale += usize::from(live != hash);
    }
    Some(stale)
}

struct Paths {
    dir: PathBuf,
    cli: PathBuf,
    previous: PathBuf,
    bundled: PathBuf,
}

impl Paths {
    fn resolve() -> Result<Self, String> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or(CHANGED)?;
        let dir = home.join(".local/bin");
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundled = exe
            .parent()
            .and_then(Path::parent)
            .ok_or(CHANGED)?
            .join("Helpers/cabin");
        Ok(Self {
            cli: dir.join("cabin"),
            previous: dir.join(".cabin-previous"),
            dir,
            bundled,
        })
    }

    fn safe_dir(&self) -> bool {
        self.dir
            .ancestors()
            .take(2)
            .all(|p| match p.symlink_metadata() {
                Ok(meta) => {
                    meta.is_dir()
                        && meta.mode() & 0o022 == 0
                        && meta.uid() == unsafe { libc::getuid() }
                }
                Err(e) => e.kind() == ErrorKind::NotFound,
            })
    }

    fn inspect(&self) -> Delivery {
        let bundled = signed_build(&self.bundled)
            .ok()
            .flatten()
            .filter(|b| b.version == VERSION);
        let entry = cabin_core::resolve_cabin_bin();
        let mut status = Delivery {
            desktop: VERSION,
            bundled,
            installed: None,
            previous: None,
            blocked: true,
            stale: None,
            usable: entry != "cabin" && (Path::new(&entry) != self.cli || !self.bundled.exists()),
            entry,
        };
        if !self.safe_dir() {
            return status;
        }
        let Ok(installed) = signed_build(&self.cli) else {
            return status;
        };
        status.stale = installed
            .as_ref()
            .and_then(|b| stale_servers(&self.cli, &b.hash));
        status.usable |= installed.is_some();
        status.installed = installed;
        let Ok(previous) = signed_build(&self.previous) else {
            return status;
        };
        status.previous = previous;
        status.blocked = status.installed.is_none() && status.entry != "cabin";
        status
    }
}

pub fn inspect() -> Result<Delivery, String> {
    Ok(Paths::resolve()?.inspect())
}

pub fn probe(
    entry: String,
    expected: Option<String>,
) -> Result<cabin_core::McpProbeResult, String> {
    let status = inspect()?;
    if !status.usable
        || status.entry != entry
        || status.installed.as_ref().map(|b| &b.hash) != expected.as_ref()
    {
        return Err(CHANGED.into());
    }
    Ok(cabin_core::clients::test_mcp_stdio_at(status.entry))
}

fn rename(from: &Path, to: &Path, flag: u32) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both NUL-terminated paths live through the synchronous system call.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), flag) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn apply(
    rollback: bool,
    expected: Option<String>,
    target: String,
    backup: Option<String>,
) -> Result<Delivery, String> {
    let p = Paths::resolve()?;
    if !p.safe_dir() {
        return Err(CHANGED.into());
    }
    fs::create_dir_all(&p.dir).map_err(|e| e.to_string())?;
    let lock = File::open(&p.dir).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| "正在更新命令行，请稍后重试。")?;
    let before = p.inspect();
    let current = before.installed.as_ref();
    let previous = before.previous.as_ref();
    let source = if rollback {
        previous
    } else {
        before.bundled.as_ref()
    }
    .ok_or(CHANGED)?;
    if before.blocked
        || current.map(|b| &b.hash) != expected.as_ref()
        || previous.map(|b| &b.hash) != backup.as_ref()
        || source.hash != target
        || current == Some(source)
        || (rollback && (current.is_none() || current != before.bundled.as_ref()))
    {
        return Err(CHANGED.into());
    }

    if !rollback {
        let stage = p.dir.join(format!(".cabin-stage-{}", std::process::id()));
        let mut file = File::options()
            .create_new(true)
            .write(true)
            .mode(0o755)
            .open(&stage)
            .map_err(|e| e.to_string())?;
        let staged = (|| -> io::Result<()> {
            io::copy(&mut File::open(&p.bundled)?, &mut file)?;
            file.sync_all()?;
            drop(file);
            if signed_build(&stage)?.as_ref() != Some(source)
                || signed_build(&p.cli)? != before.installed
                || signed_build(&p.previous)? != before.previous
            {
                return Err(io::Error::other(CHANGED));
            }
            if current.is_none() {
                rename(&stage, &p.cli, libc::RENAME_EXCL)
            } else {
                fs::rename(&stage, &p.previous)
            }
        })();
        if let Err(e) = staged {
            let _ = fs::remove_file(stage);
            return Err(format!("未替换命令行：{e}"));
        }
    }
    if current.is_some() {
        // One atomic exchange leaves the prior executable intact, including on rollback.
        rename(&p.previous, &p.cli, libc::RENAME_SWAP).map_err(|e| format!("命令行未切换：{e}"))?;
    }
    let after = p.inspect();
    if after.installed.as_ref() != Some(source) {
        return Err(CHANGED.into());
    }
    Ok(after)
}
