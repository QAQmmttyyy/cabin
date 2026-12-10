use crate::config::{now_unix, CabinPaths};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;

const MAX_EVENTS_BYTES: u64 = 2 * 1024 * 1024;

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
}

pub fn append_event(paths: &CabinPaths, event: &CabinEvent) {
    let _ = paths.ensure_dirs();
    let log_path = paths.events_log();

    // 简单防膨胀轮转
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() > MAX_EVENTS_BYTES {
            let rotated = paths.logs_dir().join("events.jsonl.1");
            let _ = fs::rename(&log_path, rotated);
        }
    }

    if let Ok(line) = serde_json::to_string(event) {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
            let _ = writeln!(file, "{line}");
        }
    }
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
    let ev = CabinEvent {
        ts: now_unix(),
        caller: caller.to_string(),
        action: action.to_string(),
        cabin: cabin.map(|s| s.to_string()),
        ok,
        duration_ms,
        summary: truncate_summary(&summary.into(), 220),
    };
    append_event(paths, &ev);
}

pub fn list_events(
    paths: &CabinPaths,
    cabin_filter: Option<&str>,
    limit: usize,
) -> Vec<CabinEvent> {
    let Ok(raw) = fs::read_to_string(paths.events_log()) else {
        return Vec::new();
    };
    let mut items: Vec<CabinEvent> = raw
        .lines()
        .filter_map(|line| serde_json::from_str::<CabinEvent>(line).ok())
        .filter(|ev| match cabin_filter {
            Some(c) => ev.cabin.as_deref() == Some(c) || ev.cabin.is_none(),
            None => true,
        })
        .collect();
    items.reverse();
    items.truncate(limit.clamp(1, 200));
    items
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

        let _ = fs::remove_dir_all(&dir);
    }
}
