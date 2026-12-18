use crate::config::{now_unix, CabinPaths};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};

pub const MAX_EVENTS_BYTES: u64 = 2 * 1024 * 1024;
pub const EVENT_SEGMENTS: usize = 4;
const MAX_RECORD: u64 = 16 * 1024;

/// 结构化操作与通信审计事件（CLI / MCP / Desktop 共享，供总控台实时可观测）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CabinEvent {
    pub ts: u64,
    /// 调用来源：mcp / cli / desktop / supervisor
    pub caller: String,
    /// 动作名：cabin_exec / start / stop / net_sync / snapshot 等
    pub action: String,
    pub cabin: Option<String>,
    pub ok: bool,
    pub duration_ms: u64,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_id: Option<String>,
    /// Failed captures have no image version. Distinguish a new attempt from
    /// replay of the same failure, even within one second with the same error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt_id: Option<String>,
}

impl CabinEvent {
    /// Older versions embedded commands and prompts in summaries. Filter both
    /// list reads and incremental notifications without rewriting the journal.
    pub fn for_display(mut self) -> Self {
        let code = match self.action.as_str() {
            "exec" | "cabin_exec" if self.summary.starts_with("$ ") => self.summary
                .rsplit_once(" (exit=").and_then(|(_, tail)| tail.strip_suffix(')')),
            "dispatch" | "cabin_dispatch" if self.summary.starts_with("派发任务 (exit=") => self.summary
                .strip_prefix("派发任务 (exit=").and_then(|s| s.split_once("): ")).map(|(n, _)| n),
            _ => return self,
        };
        if let Some(n) = code.and_then(|s| s.parse::<i32>().ok()) {
            self.ok = n == 0;
            self.summary = format!("退出码 {n}");
        } else {
            self.summary = "旧版执行内容已隐藏".into();
        }
        self
    }
}

// Stable across renames. The desktop takes the same lock while advancing its cursor.
pub fn lock_events(paths: &CabinPaths) -> std::io::Result<fs::File> {
    lock_for(paths, std::time::Duration::from_millis(750))
}

// Check the descriptor before changing permissions. A FIFO must not stall the
// desktop watcher, and a linked file is never ours to restrict or interpret.
fn private_file(path: &std::path::Path, append: bool) -> std::io::Result<fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    let file = OpenOptions::new().read(true).create(append).append(append).mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::geteuid() } {
        return Err(std::io::ErrorKind::PermissionDenied.into());
    }
    if meta.mode() & 0o077 != 0 { file.set_permissions(fs::Permissions::from_mode(meta.mode() & 0o600))?; }
    Ok(file)
}

fn lock_for(paths: &CabinPaths, timeout: std::time::Duration) -> std::io::Result<fs::File> {
    fs::create_dir_all(paths.logs_dir())?;
    if !paths.logs_dir().symlink_metadata()?.is_dir() { return Err(std::io::ErrorKind::PermissionDenied.into()); }
    // The advisory lock can be relocated independently of the journals. Never
    // read, write or chmod the lock target, only lock its stable descriptor.
    use std::os::unix::fs::OpenOptionsExt;
    let lock = OpenOptions::new().create(true).append(true).mode(0o600)
        .custom_flags(libc::O_NONBLOCK).open(paths.logs_dir().join("events.lock"))?;
    if !lock.metadata()?.is_file() { return Err(std::io::ErrorKind::PermissionDenied.into()); }
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(std::fs::TryLockError::Error(e)) => return Err(e),
            Err(_) if std::time::Instant::now() >= deadline => return Err(std::io::ErrorKind::TimedOut.into()),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(2)),
        }
    }
}

pub(crate) struct EventWriter {
    _guard: fs::File,
    file: fs::File,
}

impl EventWriter {
    pub(crate) fn open(paths: &CabinPaths) -> std::io::Result<Self> {
        Self::with_guard(paths, lock_events(paths)?)
    }

    fn with_guard(paths: &CabinPaths, guard: fs::File) -> std::io::Result<Self> {
        let log_path = paths.events_log();
        let mut file = private_file(&log_path, true)?;
        if file.metadata()?.len() >= MAX_EVENTS_BYTES - MAX_RECORD {
            // Validate all archives before the first rename, including its destination.
            for i in 1..EVENT_SEGMENTS {
                if let Err(e) = private_file(&log_path.with_extension(format!("jsonl.{i}")), false) {
                    if e.kind() != std::io::ErrorKind::NotFound { return Err(e); }
                }
            }
            // Retention is independent of desktop liveness. Readers snapshot open
            // descriptors under this lock, then do all parsing outside the lock.
            for i in (1..EVENT_SEGMENTS).rev() {
                let from = if i == 1 { log_path.clone() } else { log_path.with_extension(format!("jsonl.{}", i-1)) };
                if from.try_exists()? { fs::rename(from, log_path.with_extension(format!("jsonl.{i}")))?; }
            }
            file = private_file(&log_path, true)?;
        }
        // A crashed writer can leave half a record. Isolate it from the next one.
        if file.metadata()?.len() != 0 {
            let mut last = [0];
            file.seek(SeekFrom::End(-1))?;
            file.read_exact(&mut last)?;
            if last[0] != b'\n' { file.write_all(b"\n")?; }
        }
        Ok(Self { _guard: guard, file })
    }

    pub(crate) fn append(mut self, event: &CabinEvent) -> std::io::Result<()> {
        let mut line = serde_json::to_vec(event)?;
        line.push(b'\n');
        if line.len() as u64 > MAX_RECORD { return Err(std::io::ErrorKind::InvalidData.into()); }
        self.file.write_all(&line)
    }
}

pub fn append_event(paths: &CabinPaths, event: &CabinEvent) {
    let _ = EventWriter::open(paths).and_then(|writer| writer.append(event));
}

pub fn record_event(
    paths: &CabinPaths,
    caller: &str,
    action: &str,
    cabin: Option<&str>,
    ok: bool,
    duration_ms: u64,
    summary: impl Into<String>,
) {
    let _ = try_record_event(paths, caller, action, cabin, ok, duration_ms, summary);
}

pub(crate) fn try_record_event(
    paths: &CabinPaths, caller: &str, action: &str, cabin: Option<&str>, ok: bool,
    duration_ms: u64, summary: impl Into<String>,
) -> std::io::Result<()> {
    let ev = CabinEvent {
        ts: now_unix(),
        caller: caller.to_string(),
        action: action.to_string(),
        cabin: cabin.map(|s| s.to_string()),
        ok,
        duration_ms,
        summary: truncate_summary(&summary.into(), 220),
        preview_id: None,
        attempt_id: (!ok && matches!(action, "screen" | "cabin_screenshot")).then(|| {
            use std::sync::atomic::{AtomicU64, Ordering};
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let ns = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
            format!("{}-{ns:016x}-{:016x}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed))
        }),
    };
    // A failed capture has no new image for the runtime watcher to discover.
    // Wait out transient contention, but never retry a possibly partial write.
    let writer = if ev.attempt_id.is_some() {
        EventWriter::with_guard(paths, lock_for(paths, std::time::Duration::from_secs(3))?)?
    } else {
        EventWriter::open(paths)?
    };
    writer.append(&ev)
}

pub fn list_events(
    paths: &CabinPaths,
    cabin_filter: Option<&str>,
    limit: usize,
) -> Vec<CabinEvent> {
    let mut items = Vec::new();
    let Ok(files) = event_files(paths) else { return items };
    for (mut file, end) in files.into_iter().rev() {
        let mut raw = Vec::new();
        let start = end.saturating_sub(MAX_EVENTS_BYTES);
        if file.seek(SeekFrom::Start(start)).is_err() || file.take(end-start).read_to_end(&mut raw).is_err() { continue; }
        for line in raw.rsplit(|b| *b == b'\n') {
            let Ok(ev) = serde_json::from_slice::<CabinEvent>(line) else { continue };
            if cabin_filter.is_none() || ev.cabin.is_none() || ev.cabin.as_deref() == cabin_filter {
                items.push(ev.for_display());
                if items.len() >= limit.clamp(1, 200) { return items; }
            }
        }
    }
    items
}

pub fn event_files(paths: &CabinPaths) -> std::io::Result<Vec<(fs::File, u64)>> {
    let _guard = lock_events(paths)?;
    let mut files = Vec::new();
    for i in (0..EVENT_SEGMENTS).rev() {
        let mut path = paths.events_log();
        if i != 0 { path.set_extension(format!("jsonl.{i}")); }
        match private_file(&path, false) {
            Ok(file) => {
                let len = file.metadata()?.len();
                files.push((file, len));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            // An unsafe archive must not hide the current journal.
            Err(e) if i > 0 && (e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(libc::ELOOP)) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(files)
}

fn truncate_summary(s: &str, max_chars: usize) -> String {
    let clean = s.replace(['\n', '\r'], " ");
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_and_filters_events() {
        let dir = std::env::temp_dir().join(format!("cabin-events-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = CabinPaths::from_root(dir.clone());
        record_event(&paths, "mcp", "cabin_exec", Some("alpha"), true, 42, "echo hi");
        record_event(&paths, "cli", "start", Some("beta"), true, 1200, "started");

        let all = list_events(&paths, None, 20);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].action, "start");

        let alpha = list_events(&paths, Some("alpha"), 20);
        assert_eq!(alpha.len(), 1);
        assert_eq!(alpha[0].summary, "echo hi");

        // legacyExecutionPrivacy: do not expose either historical format or a truncated command.
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(paths.events_log(), fs::Permissions::from_mode(0o644)).unwrap();
        record_event(&paths, "mcp", "cabin_exec", Some("alpha"), true, 12, "$ hidden (exit=124)");
        record_event(&paths, "desktop", "exec", Some("alpha"), false, 32, "$ hidden…");
        record_event(&paths, "mcp", "cabin_dispatch", Some("alpha"), true, 42, "派发任务 (exit=7): hidden");
        let recent = list_events(&paths, None, 3);
        assert_eq!(recent.len(), 3);
        assert!(recent.iter().all(|e| !e.ok && !e.summary.contains("hidden")));
        assert_eq!(recent[0].summary, "退出码 7");
        assert_eq!(recent[2].summary, "退出码 124");
        assert_eq!(fs::metadata(paths.events_log()).unwrap().permissions().mode() & 0o777, 0o600);

        let _ = fs::remove_dir_all(&dir);
    }
}
