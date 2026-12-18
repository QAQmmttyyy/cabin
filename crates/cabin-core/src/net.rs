use crate::config::CabinPaths;
use crate::error::{CabinError, Result};
use crate::ssh::SshTarget;
use serde::{Deserialize, Serialize};
use std::fs;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostProxy {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkState {
    pub cabin: String,
    /// "bridged" | "direct" | "degraded" | "tunnel_missing" | "identity" | "unknown" | "stopped"
    pub mode: String,
    pub online: bool,
    pub host_proxy_port: Option<u16>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetSyncReport {
    pub cabin: String,
    pub host_proxy: Option<HostProxy>,
    pub tunnel_started: bool,
    pub system_proxy_applied: bool,
    pub outer_net_ok: bool,
    pub detail: String,
}

/// 自动探测宿主机当前生效的 HTTP/HTTPS 代理（优先读 macOS scutil --proxy，再兜底环境变量）
pub fn detect_host_proxy() -> Option<HostProxy> {
    if let Ok(out) = Command::new("scutil").arg("--proxy").output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(p) = parse_scutil_proxy(&text) {
                return Some(p);
            }
        }
    }
    for var in ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"] {
        if let Ok(val) = std::env::var(var) {
            if let Some(p) = parse_proxy_url(&val) {
                return Some(p);
            }
        }
    }
    None
}

pub fn parse_scutil_proxy(text: &str) -> Option<HostProxy> {
    let mut http_enable = false;
    let mut https_enable = false;
    let mut http_host: Option<String> = None;
    let mut http_port: Option<u16> = None;
    let mut https_host: Option<String> = None;
    let mut https_port: Option<u16> = None;

    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPEnable" => http_enable = val == "1",
            "HTTPSEnable" => https_enable = val == "1",
            "HTTPProxy" => http_host = Some(val.to_string()),
            "HTTPPort" => http_port = val.parse().ok(),
            "HTTPSProxy" => https_host = Some(val.to_string()),
            "HTTPSPort" => https_port = val.parse().ok(),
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
    None
}

pub fn parse_proxy_url(raw: &str) -> Option<HostProxy> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let no_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let authority = no_scheme.split('/').next().unwrap_or(no_scheme);
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    let (host, port_s) = host_port.rsplit_once(':')?;
    let port: u16 = port_s.parse().ok()?;
    if host.is_empty() {
        return None;
    }
    Some(HostProxy {
        host: host.to_string(),
        port,
    })
}

fn is_proxy_tunnel(command: &str) -> bool {
    let mut args = command.split_whitespace();
    let Some(bin) = args.next() else { return false };
    (bin == "ssh" || bin.ends_with("/ssh")) && args.next() == Some("-N")
        && command.contains(" -o ExitOnForwardFailure=yes ") && command.contains(" -R 127.0.0.1:")
}

pub fn stop_proxy_tunnel(paths: &CabinPaths, cabin_name: &str) {
    let pid_file = paths.logs_dir().join(format!("{cabin_name}-proxy.pid"));
    if let Ok(raw) = fs::read_to_string(&pid_file) {
        // A recycled PID must not turn a stale tunnel file into a signal to another app.
        if let Ok(pid @ 2..=i32::MAX) = raw.trim().parse::<i32>() {
            let pid = pid.to_string();
            if Command::new("/bin/ps").args(["-ww", "-p", &pid, "-o", "command="])
                .output().is_ok_and(|out| is_proxy_tunnel(&String::from_utf8_lossy(&out.stdout)))
            {
                let _ = Command::new("kill").arg(pid).output();
            }
        }
    }
    let _ = fs::remove_file(pid_file);
}

/// 将宿主机网络代理透明桥接到计算舱内（127.0.0.1:<port>），同步 macOS 系统代理 + Shell 环境变量
pub fn sync_guest_network(
    paths: &CabinPaths,
    cabin_name: &str,
    target: &SshTarget,
    sudo_password: &str,
) -> Result<NetSyncReport> {
    let Some(proxy) = detect_host_proxy() else {
        // 宿主机无本地代理，直接测外网
        let result = check_guest_outer_net(target, None);
        return Ok(NetSyncReport {
            cabin: cabin_name.to_string(),
            host_proxy: None,
            tunnel_started: false,
            system_proxy_applied: false,
            outer_net_ok: result.is_ok(),
            detail: result.unwrap_or_else(|e| e.into()),
        });
    };

    // Verify via a fresh session before touching an existing tunnel.
    if !target.probe()? {
        return Err(CabinError::InvalidArgument("无法登录计算舱，原代理隧道未改动。".into()));
    }
    let port = proxy.port;
    let forward = format!("127.0.0.1:{port}:{}:{port}", proxy.host);

    let mut ssh_args = vec!["-N".into()];
    ssh_args.extend(target.base_args(8, false)?);
    ssh_args.extend(["-o".into(), "ExitOnForwardFailure=yes".into(), "-R".into(), forward]);
    ssh_args.push(format!("{}@{}", target.user, target.host));
    stop_proxy_tunnel(paths, cabin_name);

    // The long-lived tunnel belongs to the VM, not to the desktop's launchd group.
    use std::os::unix::process::CommandExt;
    let mut child = Command::new("ssh")
        .process_group(0)
        .args(&ssh_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let pid_file = paths.logs_dir().join(format!("{cabin_name}-proxy.pid"));
    // Keep ownership until both the forwarder and its guest listener are ready.
    // An unrelated listener can answer while ExitOnForwardFailure is exiting.
    let ready = (|| -> Result<bool> {
        let cmd = format!("nc -z -w 1 127.0.0.1 {port} >/dev/null 2>&1 && echo OK");
        for _ in 0..8 {
            if child.try_wait()?.is_some() { break; }
            let out = target.exec_with_options(&cmd, None, Some(6))?;
            if out.exit_code == 0 && out.stdout.trim() == "OK" {
                if child.try_wait()?.is_some() { break; }
                fs::write(&pid_file, child.id().to_string())?;
                return Ok(true);
            }
            if out.exit_code != 1 { break; }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        Ok(false)
    })();
    if !matches!(ready, Ok(true)) {
        let _ = child.kill();
        let _ = child.wait();
        ready?;
        return Ok(NetSyncReport {
            cabin: cabin_name.to_string(),
            host_proxy: Some(proxy),
            tunnel_started: false,
            system_proxy_applied: false,
            outer_net_ok: false,
            detail: "未确认代理隧道已连通，未更改舱内代理设置。请检查连接后重试。".into(),
        });
    }
    crate::detach_child(child);

    // 2. 在舱内配置 macOS 系统全局代理（Safari/Chrome/所有 App 生效）+ Shell 环境变量（curl/git/cargo/npm/pi 生效）
    let setup_script = format!(
        r#"
set -e
IFS= read -r PASS
PORT={port}
networksetup -listallnetworkservices | tail -n +2 | grep -v '^\*' | while IFS= read -r svc; do
  [ -z "$svc" ] && continue
  echo "$PASS" | sudo -S networksetup -setwebproxy "$svc" 127.0.0.1 "$PORT" >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setwebproxystate "$svc" on >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setsecurewebproxy "$svc" 127.0.0.1 "$PORT" >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setsecurewebproxystate "$svc" on >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setsocksfirewallproxy "$svc" 127.0.0.1 "$PORT" >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setsocksfirewallproxystate "$svc" on >/dev/null 2>&1 || true
  echo "$PASS" | sudo -S networksetup -setproxybypassdomains "$svc" localhost 127.0.0.1 "*.local" "192.168.*" >/dev/null 2>&1 || true
done

cat > "$HOME/.cabin_proxy.sh" <<EOF
export http_proxy="http://127.0.0.1:$PORT"
export https_proxy="http://127.0.0.1:$PORT"
export HTTP_PROXY="http://127.0.0.1:$PORT"
export HTTPS_PROXY="http://127.0.0.1:$PORT"
export all_proxy="socks5://127.0.0.1:$PORT"
export ALL_PROXY="socks5://127.0.0.1:$PORT"
export no_proxy="localhost,127.0.0.1,*.local,192.168.*"
export NO_PROXY="localhost,127.0.0.1,*.local,192.168.*"
EOF

for rc in "$HOME/.zprofile" "$HOME/.zshrc" "$HOME/.bash_profile"; do
  touch "$rc"
  grep -q '.cabin_proxy.sh' "$rc" || echo '[ -f "$HOME/.cabin_proxy.sh" ] && source "$HOME/.cabin_proxy.sh"' >> "$rc"
done
echo "PROXY_CONFIGURED"
"#
    );

    let cfg_res = target.exec_with_password(&setup_script, sudo_password)?;
    let system_proxy_applied = cfg_res.stdout.contains("PROXY_CONFIGURED");
    let result = check_guest_outer_net(target, Some(port));

    Ok(NetSyncReport {
        cabin: cabin_name.to_string(),
        host_proxy: Some(proxy),
        tunnel_started: true,
        system_proxy_applied,
        outer_net_ok: result.is_ok(),
        detail: result.unwrap_or_else(|e| e.into()),
    })
}

/// 快速探测舱内当前外网状态，不破坏现有隧道
pub fn probe_network_state(
    cabin_name: &str,
    target: &SshTarget,
) -> NetworkState {
    let port = detect_host_proxy().map(|p| p.port);
    let state = |mode: &str, online, summary| NetworkState {
        cabin: cabin_name.into(), mode: mode.into(), online, host_proxy_port: port, summary,
    };
    if let Some(p) = port {
        let cmd = format!("nc -z -w 1 127.0.0.1 {p} >/dev/null 2>&1 && echo OK");
        match target.exec_with_options(&cmd, None, Some(6)) {
            Ok(out) if out.exit_code == 0 && out.stdout.trim() == "OK" => (),
            Ok(out) if out.exit_code == 1 => return state("tunnel_missing", false, format!("尚未连通舱内代理端口 :{p}")),
            Err(CabinError::HostIdentity) => return state("identity", false, IDENTITY.into()),
            _ => return state("unknown", false, UNKNOWN.into()),
        }
    }
    match check_guest_outer_net(target, port) {
        Ok(summary) => state(if port.is_some() { "bridged" } else { "direct" }, true, summary),
        Err(UNKNOWN) => state("unknown", false, UNKNOWN.into()),
        Err(IDENTITY) => state("identity", false, IDENTITY.into()),
        Err(detail) => state("degraded", false, detail.into()),
    }
}

/// 幂等自愈网络守护：若宿主机代理端口变更或反向隧道断开，自动静默重建；健康时直接返回
pub fn ensure_guest_network(
    paths: &CabinPaths,
    cabin_name: &str,
    target: &SshTarget,
    sudo_password: &str,
) -> Result<NetworkState> {
    let state = probe_network_state(cabin_name, target);
    if state.mode != "tunnel_missing" {
        return Ok(state);
    }
    let report = sync_guest_network(paths, cabin_name, target, sudo_password)?;
    let port = report.host_proxy.as_ref().map(|p| p.port);
    Ok(NetworkState {
        cabin: cabin_name.to_string(),
        mode: if report.outer_net_ok {
            if port.is_some() { "bridged".into() } else { "direct".into() }
        } else {
            "degraded".into()
        },
        online: report.outer_net_ok,
        host_proxy_port: port,
        summary: if report.outer_net_ok {
            match port {
                Some(p) => format!("外网正常 · 代理 :{p}"),
                None => "外网正常 · 直连".into(),
            }
        } else {
            report.detail
        },
    })
}

const UNKNOWN: &str = "暂未能确认舱内网络状态";
const IDENTITY: &str = "无法确认 SSH 主机身份";

fn check_guest_outer_net(target: &SshTarget, port: Option<u16>) -> std::result::Result<String, &'static str> {
    let route = match port {
        Some(p) => format!("--noproxy '' -x http://127.0.0.1:{p}"),
        None => "--noproxy '*'".into(),
    };
    let mut dns = true;
    for site in ["https://www.google.com", "https://github.com"] {
        let cmd = format!("curl -sI --suppress-connect-headers --max-time 3 {route} {site}");
        match target.exec_with_options(&cmd, None, Some(6)) {
            Ok(out) if out.exit_code == 0 && out.stdout.starts_with("HTTP/") => {
                return Ok(port.map_or_else(|| "外网正常 · 直连".into(), |p| format!("外网正常 · 代理 :{p}")));
            }
            Err(CabinError::HostIdentity) => return Err(IDENTITY),
            Ok(out) if out.exit_code == 6 => (),
            Ok(out) if matches!(out.exit_code, 0..=99) => dns = false,
            _ => return Err(UNKNOWN),
        }
    }
    Err(if dns { "两个站点的域名解析均未成功" } else { "暂未收到两个站点（Google、GitHub）的有效响应" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_pid_must_not_stop_an_unrelated_process() {
        let tunnel = "ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:7890:127.0.0.1:7890 admin@guest";
        assert!(is_proxy_tunnel(tunnel));
        assert!(is_proxy_tunnel(&format!("/usr/bin/{tunnel}")));
        assert!(!is_proxy_tunnel(&format!("/bin/sh -c {tunnel}")));
        assert!(!is_proxy_tunnel("ssh -N -L 127.0.0.1:7890:localhost:80 admin@guest"));
        assert!(!is_proxy_tunnel(""));
    }

    #[test]
    fn parses_scutil_proxy_output() {
        let sample = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}
"#;
        let p = parse_scutil_proxy(sample).expect("proxy");
        assert_eq!(p.host, "127.0.0.1");
        assert_eq!(p.port, 7890);
    }

    #[test]
    fn parses_proxy_url_variants() {
        let p1 = parse_proxy_url("http://127.0.0.1:7890").expect("http");
        assert_eq!(p1.host, "127.0.0.1");
        assert_eq!(p1.port, 7890);
        let p2 = parse_proxy_url("socks5://127.0.0.1:1080/").expect("socks");
        assert_eq!(p2.port, 1080);
    }
}
