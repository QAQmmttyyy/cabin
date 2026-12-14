use crate::config::{now_unix, CabinPaths};
use crate::error::Result;
use crate::net::{parse_proxy_url, HostProxy};
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const KNOWN_LOCAL_PROXY_CLIENTS: &[&str] = &[
    "FlClash",
    "FlClashCore",
    "ClashX",
    "ClashX Pro",
    "Clash Verge",
    "clash-verge",
    "mihomo",
    "Surge",
    "Stash",
    "V2rayU",
    "Shadowrocket",
    "sing-box",
];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StartProxyGuardOptions {
    /// 显式确认宿主机本地代理在 VM 冷启动网络变更期间可能波动，放行启动
    pub allow_risky_start: bool,
}

impl StartProxyGuardOptions {
    pub fn from_env() -> Self {
        let allow = std::env::var("CABIN_ALLOW_PROXY_RISK")
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false);
        Self {
            allow_risky_start: allow,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProxyRiskLevel {
    None,
    Low,
    High,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostProxySnapshot {
    pub proxy: Option<HostProxy>,
    pub system_proxy: Option<HostProxy>,
    pub env_proxy: Option<HostProxy>,
    pub system_proxy_enabled: bool,
    pub is_loopback: bool,
    pub reachable: bool,
    pub detected_clients: Vec<String>,
}

impl HostProxySnapshot {
    pub fn has_active_proxy(&self) -> bool {
        self.proxy.is_some() && self.reachable
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PreStartAssessment {
    pub risk: ProxyRiskLevel,
    pub blocked: bool,
    pub snapshot: HostProxySnapshot,
    pub reason: String,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostProxyBaseline {
    pub cabin: Option<String>,
    pub recorded_at: u64,
    pub had_active_proxy: bool,
    pub proxy: Option<HostProxy>,
    pub system_proxy_enabled: bool,
    pub detected_clients: Vec<String>,
}

impl HostProxyBaseline {
    pub fn from_snapshot(cabin: Option<&str>, snapshot: &HostProxySnapshot) -> Self {
        Self {
            cabin: cabin.map(|s| s.to_string()),
            recorded_at: now_unix(),
            had_active_proxy: snapshot.has_active_proxy(),
            proxy: snapshot.proxy.clone(),
            system_proxy_enabled: snapshot.system_proxy_enabled,
            detected_clients: snapshot.detected_clients.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProxyInterruption {
    pub expected_proxy: HostProxy,
    pub phase: String,
    pub reasons: Vec<String>,
}

impl ProxyInterruption {
    pub fn format_message(&self) -> String {
        self.format_message_for_cabin(None)
    }

    pub fn format_message_for_cabin(&self, cabin: Option<&str>) -> String {
        let endpoint = format!("{}:{}", self.expected_proxy.host, self.expected_proxy.port);
        let joined = self.reasons.join("；");
        let recovery_hint = match cabin {
            Some(name) => format!(
                "若为意外中断请在宿主机手动恢复代理后重试；若为主动切换/关闭代理，可执行 `cabin proxy-check --refresh-cabin {name}`（或在 exec/dispatch 显式传入 --ack-proxy-change / MCP acknowledge_proxy_change=true）确认并刷新基线，无需停止计算舱。"
            ),
            None => "若为意外中断请在宿主机手动恢复代理后重试；若为主动切换/关闭代理，请刷新基线后重试。".to_string(),
        };
        format!(
            "阶段 [{}] 检测到宿主机原活跃代理 {} 中断（{}）。已阻止后续测试与舱内执行，避免级联失败。Cabin 未自动修改或恢复宿主机网络/代理配置，{}",
            self.phase, endpoint, joined, recovery_hint
        )
    }
}

/// 纯只读探测宿主机当前代理配置、连通性与本地代理进程（不修改任何网络/进程状态）
pub fn inspect_host_proxy() -> HostProxySnapshot {
    let scutil_text = Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let system_proxy = parse_scutil_any_proxy(&scutil_text);
    let env_proxy = detect_env_proxy();
    let ps_text = Command::new("ps")
        .args(["-axo", "comm="])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let detected_clients = parse_detected_proxy_clients(&ps_text);

    let proxy = system_proxy.clone().or_else(|| env_proxy.clone());
    let reachable = proxy
        .as_ref()
        .map(|p| probe_tcp_reachable(&p.host, p.port, Duration::from_millis(500)))
        .unwrap_or(false);

    build_snapshot(system_proxy, env_proxy, reachable, detected_clients)
}

pub fn build_snapshot(
    system_proxy: Option<HostProxy>,
    env_proxy: Option<HostProxy>,
    reachable: bool,
    detected_clients: Vec<String>,
) -> HostProxySnapshot {
    let system_proxy_enabled = system_proxy.is_some();
    let proxy = system_proxy.clone().or_else(|| env_proxy.clone());
    let is_loopback = proxy
        .as_ref()
        .map(|p| is_loopback_host(&p.host))
        .unwrap_or(false);
    HostProxySnapshot {
        proxy,
        system_proxy,
        env_proxy,
        system_proxy_enabled,
        is_loopback,
        reachable,
        detected_clients,
    }
}

/// 解析 macOS `scutil --proxy` 输出（覆盖 HTTPS / HTTP / SOCKS）
pub fn parse_scutil_any_proxy(text: &str) -> Option<HostProxy> {
    let mut http_enable = false;
    let mut https_enable = false;
    let mut socks_enable = false;
    let mut http_host: Option<String> = None;
    let mut http_port: Option<u16> = None;
    let mut https_host: Option<String> = None;
    let mut https_port: Option<u16> = None;
    let mut socks_host: Option<String> = None;
    let mut socks_port: Option<u16> = None;

    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPEnable" => http_enable = val == "1",
            "HTTPSEnable" => https_enable = val == "1",
            "SOCKSEnable" => socks_enable = val == "1",
            "HTTPProxy" => http_host = Some(val.to_string()),
            "HTTPPort" => http_port = val.parse().ok(),
            "HTTPSProxy" => https_host = Some(val.to_string()),
            "HTTPSPort" => https_port = val.parse().ok(),
            "SOCKSProxy" => socks_host = Some(val.to_string()),
            "SOCKSPort" => socks_port = val.parse().ok(),
            _ => {}
        }
    }

    if https_enable {
        if let (Some(host), Some(port)) = (https_host, https_port) {
            return Some(HostProxy { host, port });
        }
    }
    if http_enable {
        if let (Some(host), Some(port)) = (http_host, http_port) {
            return Some(HostProxy { host, port });
        }
    }
    if socks_enable {
        if let (Some(host), Some(port)) = (socks_host, socks_port) {
            return Some(HostProxy { host, port });
        }
    }
    None
}

fn detect_env_proxy() -> Option<HostProxy> {
    for var in [
        "https_proxy",
        "HTTPS_PROXY",
        "http_proxy",
        "HTTP_PROXY",
        "all_proxy",
        "ALL_PROXY",
    ] {
        if let Ok(val) = std::env::var(var) {
            if let Some(p) = parse_proxy_url(&val) {
                return Some(p);
            }
        }
    }
    None
}

pub fn parse_detected_proxy_clients(ps_comm_output: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in ps_comm_output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let base = Path::new(trimmed)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(trimmed);
        for &client in KNOWN_LOCAL_PROXY_CLIENTS {
            if base.eq_ignore_ascii_case(client) && !found.iter().any(|c| c == client) {
                found.push(client.to_string());
            }
        }
    }
    found.sort();
    found
}

pub fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']');
    h.eq_ignore_ascii_case("localhost") || h == "::1" || h == "127.0.0.1" || h.starts_with("127.")
}

pub fn probe_tcp_reachable(host: &str, port: u16, timeout: Duration) -> bool {
    let addr_str = format!("{host}:{port}");
    let Ok(addrs) = addr_str.to_socket_addrs() else {
        return false;
    };
    let candidates: Vec<SocketAddr> = addrs.take(4).collect();
    for addr in candidates {
        if TcpStream::connect_timeout(&addr, timeout).is_ok() {
            return true;
        }
    }
    false
}

/// 启动前评估宿主机代理依赖与风险：
/// - 无代理用户：无风险，直接放行；
/// - 既有运行中计算舱：不会触发 VM 冷启动/虚拟网桥新建，直接放行；
/// - 宿主机存在活跃本地回环代理（或已配置代理但不可达）且未显式放行：默认阻止风险启动。
pub fn evaluate_pre_start(
    snapshot: &HostProxySnapshot,
    vm_already_running: bool,
    opts: StartProxyGuardOptions,
) -> PreStartAssessment {
    let Some(proxy) = snapshot.proxy.as_ref() else {
        return PreStartAssessment {
            risk: ProxyRiskLevel::None,
            blocked: false,
            snapshot: snapshot.clone(),
            reason: "宿主机未配置活跃代理，无代理中断风险".into(),
            hint: None,
        };
    };

    if vm_already_running {
        return PreStartAssessment {
            risk: ProxyRiskLevel::None,
            blocked: false,
            snapshot: snapshot.clone(),
            reason: "目标计算舱已在运行，不会触发新的虚拟网桥初始化".into(),
            hint: None,
        };
    }

    let endpoint = format!("{}:{}", proxy.host, proxy.port);
    let source = match (snapshot.system_proxy.is_some(), snapshot.env_proxy.is_some()) {
        (true, true) => "系统代理与环境变量",
        (true, false) => "系统代理",
        (false, true) => "环境变量",
        (false, false) => "未知来源",
    };
    let clients_note = if snapshot.detected_clients.is_empty() {
        String::new()
    } else {
        format!("，检测到本地代理进程：{}", snapshot.detected_clients.join(", "))
    };

    if !snapshot.reachable {
        return PreStartAssessment {
            risk: ProxyRiskLevel::High,
            blocked: !opts.allow_risky_start,
            snapshot: snapshot.clone(),
            reason: format!(
                "启动前检测到宿主机已配置代理 {endpoint}（来源：{source}{clients_note}），但当前不可达。未能保障代理可用，默认阻止启动（Cabin 未启动虚拟机，也未修改宿主机网络或代理）。"
            ),
            hint: Some(
                "请先在宿主机手动检查并恢复代理；若确认本次启动不依赖该代理，可显式传入 --allow-proxy-risk（MCP: allow_proxy_risk=true 或 CABIN_ALLOW_PROXY_RISK=1）放行。"
                    .into(),
            ),
        };
    }

    if snapshot.is_loopback {
        return PreStartAssessment {
            risk: ProxyRiskLevel::High,
            blocked: !opts.allow_risky_start,
            snapshot: snapshot.clone(),
            reason: format!(
                "启动前检测到宿主机活跃本地代理 {endpoint}（来源：{source}{clients_note}）。冷启动计算舱会经 Apple Virtualization.framework 拉起 vmenet/bridge100 并触发宿主机网络配置变更，无法保障当前活跃代理不中断，已默认阻止风险启动（Cabin 未启动虚拟机，也未修改宿主机网络或代理）。"
            ),
            hint: Some(
                "建议优先复用已在运行的计算舱；若确认本次自举测试已做好应对或可容忍代理波动，可显式传入 --allow-proxy-risk（MCP: allow_proxy_risk=true 或 CABIN_ALLOW_PROXY_RISK=1）放行；放行后若启动期间或之后原代理中断，Cabin 仍会立即阻止后续测试。"
                    .into(),
            ),
        };
    }

    PreStartAssessment {
        risk: ProxyRiskLevel::Low,
        blocked: false,
        snapshot: snapshot.clone(),
        reason: format!(
            "宿主机配置了远端代理 {endpoint}（来源：{source}）且当前可达，继续启动并监控代理连续性"
        ),
        hint: None,
    }
}

pub fn format_blocked_message(assessment: &PreStartAssessment) -> String {
    match &assessment.hint {
        Some(h) => format!("{} 建议：{}", assessment.reason, h),
        None => assessment.reason.clone(),
    }
}

/// 对比基线与当前快照，检测原有活跃代理是否在启动期间或之后发生中断
pub fn verify_continuity(
    baseline: &HostProxyBaseline,
    current: &HostProxySnapshot,
    phase: &str,
) -> std::result::Result<(), ProxyInterruption> {
    if !baseline.had_active_proxy {
        return Ok(());
    }
    let Some(expected) = baseline.proxy.as_ref() else {
        return Ok(());
    };

    let mut reasons = Vec::new();

    if baseline.system_proxy_enabled && !current.system_proxy_enabled {
        reasons.push("宿主机系统代理已从启用变为关闭".to_string());
    }

    match current.proxy.as_ref() {
        None => {
            reasons.push(format!(
                "宿主机代理配置已消失（原配置 {}:{}）",
                expected.host, expected.port
            ));
        }
        Some(now_proxy) if now_proxy != expected => {
            reasons.push(format!(
                "宿主机代理配置发生变化（原 {}:{}，现 {}:{}）",
                expected.host, expected.port, now_proxy.host, now_proxy.port
            ));
        }
        Some(_) => {
            if !current.reachable {
                reasons.push(format!(
                    "原活跃代理 {}:{} 当前不可达（端口未监听或连接被拒）",
                    expected.host, expected.port
                ));
            }
        }
    }

    if !reasons.is_empty() {
        let missing_clients: Vec<&String> = baseline
            .detected_clients
            .iter()
            .filter(|c| !current.detected_clients.contains(c))
            .collect();
        if !missing_clients.is_empty() {
            let names: Vec<&str> = missing_clients.iter().map(|s| s.as_str()).collect();
            reasons.push(format!("原活跃代理进程已退出：{}", names.join(", ")));
        }
        return Err(ProxyInterruption {
            expected_proxy: expected.clone(),
            phase: phase.to_string(),
            reasons,
        });
    }

    Ok(())
}

pub fn save_proxy_baseline(paths: &CabinPaths, cabin_name: &str, baseline: &HostProxyBaseline) -> Result<()> {
    paths.ensure_dirs()?;
    let file = paths.proxy_guard_file(cabin_name);
    let bytes = serde_json::to_vec_pretty(baseline)?;
    fs::write(file, bytes)?;
    Ok(())
}

pub fn load_proxy_baseline(paths: &CabinPaths, cabin_name: &str) -> Result<Option<HostProxyBaseline>> {
    let file = paths.proxy_guard_file(cabin_name);
    if !file.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(file)?;
    Ok(Some(serde_json::from_str(&raw)?))
}

pub fn clear_proxy_baseline(paths: &CabinPaths, cabin_name: &str) {
    let _ = fs::remove_file(paths.proxy_guard_file(cabin_name));
}

pub fn save_baseline_to_path(path: &Path, baseline: &HostProxyBaseline) -> Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let bytes = serde_json::to_vec_pretty(baseline)?;
    fs::write(path, bytes)?;
    Ok(())
}

pub fn load_baseline_from_path(path: &Path) -> Result<HostProxyBaseline> {
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loopback_proxy() -> HostProxy {
        HostProxy {
            host: "127.0.0.1".into(),
            port: 7890,
        }
    }

    fn remote_proxy() -> HostProxy {
        HostProxy {
            host: "10.20.30.40".into(),
            port: 8080,
        }
    }

    #[test]
    fn no_proxy_user_is_never_blocked() {
        let snap = build_snapshot(None, None, false, vec![]);
        let res = evaluate_pre_start(&snap, false, StartProxyGuardOptions::default());
        assert_eq!(res.risk, ProxyRiskLevel::None);
        assert!(!res.blocked);
    }

    #[test]
    fn existing_running_cabin_is_not_blocked_even_with_local_proxy() {
        let snap = build_snapshot(
            Some(loopback_proxy()),
            None,
            true,
            vec!["FlClash".into(), "FlClashCore".into()],
        );
        let res = evaluate_pre_start(&snap, true, StartProxyGuardOptions::default());
        assert_eq!(res.risk, ProxyRiskLevel::None);
        assert!(!res.blocked);
    }

    #[test]
    fn active_local_proxy_blocks_cold_start_by_default() {
        let snap = build_snapshot(
            Some(loopback_proxy()),
            None,
            true,
            vec!["FlClash".into(), "FlClashCore".into()],
        );
        let res = evaluate_pre_start(&snap, false, StartProxyGuardOptions::default());
        assert_eq!(res.risk, ProxyRiskLevel::High);
        assert!(res.blocked);
        assert!(res.reason.contains("127.0.0.1:7890"));
        assert!(res.reason.contains("FlClash"));
        assert!(res.reason.contains("未修改宿主机网络或代理"));
    }

    #[test]
    fn active_local_proxy_allows_cold_start_when_explicitly_opted_in() {
        let snap = build_snapshot(
            Some(loopback_proxy()),
            None,
            true,
            vec!["FlClash".into(), "FlClashCore".into()],
        );
        let res = evaluate_pre_start(
            &snap,
            false,
            StartProxyGuardOptions {
                allow_risky_start: true,
            },
        );
        assert_eq!(res.risk, ProxyRiskLevel::High);
        assert!(!res.blocked);
    }

    #[test]
    fn configured_but_unreachable_proxy_blocks_cold_start_by_default() {
        let snap = build_snapshot(Some(loopback_proxy()), None, false, vec!["FlClash".into()]);
        let res = evaluate_pre_start(&snap, false, StartProxyGuardOptions::default());
        assert_eq!(res.risk, ProxyRiskLevel::High);
        assert!(res.blocked);
        assert!(res.reason.contains("当前不可达"));
    }

    #[test]
    fn remote_reachable_proxy_is_low_risk_and_allowed() {
        let snap = build_snapshot(Some(remote_proxy()), None, true, vec![]);
        let res = evaluate_pre_start(&snap, false, StartProxyGuardOptions::default());
        assert_eq!(res.risk, ProxyRiskLevel::Low);
        assert!(!res.blocked);
    }

    #[test]
    fn continuity_detects_flclash_core_stop_and_system_proxy_disable() {
        let before = build_snapshot(
            Some(loopback_proxy()),
            None,
            true,
            vec!["FlClash".into(), "FlClashCore".into()],
        );
        let baseline = HostProxyBaseline::from_snapshot(Some("demo"), &before);

        // 模拟事件：FlClashCore 退出，系统代理关闭，7890 不再监听
        let after = build_snapshot(None, None, false, vec!["FlClash".into()]);
        let err = verify_continuity(&baseline, &after, "startup").expect_err("must detect drop");
        assert_eq!(err.phase, "startup");
        let msg = err.format_message();
        assert!(msg.contains("127.0.0.1:7890"));
        assert!(msg.contains("系统代理已从启用变为关闭"));
        assert!(msg.contains("FlClashCore"));
        assert!(msg.contains("未自动修改或恢复宿主机网络/代理配置"));
    }

    #[test]
    fn continuity_detects_port_unreachable_even_when_env_var_remains() {
        let before = build_snapshot(None, Some(loopback_proxy()), true, vec![]);
        let baseline = HostProxyBaseline::from_snapshot(Some("demo"), &before);

        let after = build_snapshot(None, Some(loopback_proxy()), false, vec![]);
        let err = verify_continuity(&baseline, &after, "pre-exec").expect_err("must detect drop");
        assert!(err.format_message().contains("当前不可达"));
    }

    #[test]
    fn continuity_passes_when_proxy_stays_healthy_or_no_proxy_initially() {
        let before = build_snapshot(
            Some(loopback_proxy()),
            None,
            true,
            vec!["FlClash".into(), "FlClashCore".into()],
        );
        let baseline = HostProxyBaseline::from_snapshot(Some("demo"), &before);
        assert!(verify_continuity(&baseline, &before, "post-start").is_ok());

        let no_proxy = build_snapshot(None, None, false, vec![]);
        let no_proxy_base = HostProxyBaseline::from_snapshot(Some("demo"), &no_proxy);
        assert!(verify_continuity(&no_proxy_base, &no_proxy, "pre-exec").is_ok());
    }

    #[test]
    fn parses_scutil_socks_and_http_proxies() {
        let socks_only = r#"
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 1
  SOCKSProxy : 127.0.0.1
  SOCKSPort : 7891
}
"#;
        let p = parse_scutil_any_proxy(socks_only).expect("socks");
        assert_eq!(p.host, "127.0.0.1");
        assert_eq!(p.port, 7891);

        let disabled = r#"
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}
"#;
        assert!(parse_scutil_any_proxy(disabled).is_none());
    }

    #[test]
    fn detects_known_proxy_clients_from_ps_output() {
        let ps = "/Applications/FlClash.app/Contents/MacOS/FlClash\n/Applications/FlClash.app/Contents/MacOS/FlClashCore\n/usr/bin/ssh\n";
        let clients = parse_detected_proxy_clients(ps);
        assert_eq!(clients, vec!["FlClash".to_string(), "FlClashCore".to_string()]);
    }

    #[test]
    fn baseline_persistence_roundtrip_and_clear() {
        let dir = std::env::temp_dir().join(format!("cabin-proxy-guard-test-{}", now_unix()));
        let paths = CabinPaths::from_root(dir.clone());
        let snap = build_snapshot(Some(loopback_proxy()), None, true, vec!["FlClashCore".into()]);
        let baseline = HostProxyBaseline::from_snapshot(Some("e2e"), &snap);
        save_proxy_baseline(&paths, "e2e", &baseline).expect("save");
        let loaded = load_proxy_baseline(&paths, "e2e")
            .expect("load")
            .expect("some");
        assert_eq!(loaded, baseline);
        clear_proxy_baseline(&paths, "e2e");
        assert!(load_proxy_baseline(&paths, "e2e").expect("load2").is_none());
        let _ = fs::remove_dir_all(dir);
    }
}
