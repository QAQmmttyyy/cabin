use crate::config::CabinPaths;
use crate::error::Result;
use crate::ssh::{shell_quote, SshTarget};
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
    /// "bridged" | "direct" | "degraded" | "stopped"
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
        let ok = check_guest_outer_net(target, None);
        return Ok(NetSyncReport {
            cabin: cabin_name.to_string(),
            host_proxy: None,
            tunnel_started: false,
            system_proxy_applied: false,
            outer_net_ok: ok,
            detail: if ok {
                "宿主机未启用本地代理，舱内直连外网正常".into()
            } else {
                "舱内直连 Google 的检查未通过".into()
            },
        });
    };

    // 1. 清理旧隧道并拉起新的 SSH 反向隧道（guest 127.0.0.1:<port> -> host <proxy.host>:<port>）
    stop_proxy_tunnel(paths, cabin_name);
    let port = proxy.port;
    let forward = format!("127.0.0.1:{port}:{}:{port}", proxy.host);

    let mut ssh_args: Vec<String> = vec![
        "-N".into(),
        "-o".into(),
        "StrictHostKeyChecking=no".into(),
        "-o".into(),
        "UserKnownHostsFile=/dev/null".into(),
        "-o".into(),
        "LogLevel=ERROR".into(),
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ExitOnForwardFailure=yes".into(),
        "-o".into(),
        "ServerAliveInterval=15".into(),
        "-o".into(),
        "ServerAliveCountMax=3".into(),
        "-R".into(),
        forward,
    ];
    if let Some(k) = &target.key {
        if !k.trim().is_empty() {
            ssh_args.push("-i".into());
            ssh_args.push(k.clone());
        }
    }
    ssh_args.push(format!("{}@{}", target.user, target.host));

    // The long-lived tunnel belongs to the VM, not to the desktop's launchd group.
    use std::os::unix::process::CommandExt;
    let child = Command::new("ssh")
        .process_group(0)
        .args(&ssh_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let pid_file = paths.logs_dir().join(format!("{cabin_name}-proxy.pid"));
    let _ = fs::write(&pid_file, crate::detach_child(child).to_string());

    // 等待反向隧道在 guest 端监听就绪（最多 4 秒）
    let mut tunnel_ready = false;
    for _ in 0..8 {
        if let Ok(out) = target.exec(&format!("nc -z -w 1 127.0.0.1 {port} >/dev/null 2>&1 && echo OK")) {
            if out.stdout.contains("OK") {
                tunnel_ready = true;
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }

    // 2. 在舱内配置 macOS 系统全局代理（Safari/Chrome/所有 App 生效）+ Shell 环境变量（curl/git/cargo/npm/pi 生效）
    let pass_q = shell_quote(sudo_password);
    let setup_script = format!(
        r#"
set -e
PASS={pass_q}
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

    let cfg_res = target.exec(&setup_script)?;
    let system_proxy_applied = cfg_res.stdout.contains("PROXY_CONFIGURED");
    let outer_net_ok = check_guest_outer_net(target, Some(port));

    Ok(NetSyncReport {
        cabin: cabin_name.to_string(),
        host_proxy: Some(proxy),
        tunnel_started: tunnel_ready,
        system_proxy_applied,
        outer_net_ok,
        detail: if outer_net_ok {
            format!("外网正常（经宿主机代理 :{port}）")
        } else {
            format!("舱内通过代理 :{port} 访问 Google 的检查未通过")
        },
    })
}

/// 快速探测舱内当前外网状态，不破坏现有隧道
pub fn probe_network_state(
    cabin_name: &str,
    target: &SshTarget,
) -> NetworkState {
    let host_proxy = detect_host_proxy();
    match host_proxy {
        Some(p) => {
            let tunnel_alive = target
                .exec(&format!("nc -z -w 1 127.0.0.1 {} >/dev/null 2>&1 && echo OK", p.port))
                .map(|o| o.stdout.contains("OK"))
                .unwrap_or(false);
            if !tunnel_alive {
                return NetworkState {
                    cabin: cabin_name.to_string(),
                    mode: "degraded".into(),
                    online: false,
                    host_proxy_port: Some(p.port),
                    summary: format!("尚未连通舱内代理端口 :{}", p.port),
                };
            }
            let ok = check_guest_outer_net(target, Some(p.port));
            NetworkState {
                cabin: cabin_name.to_string(),
                mode: if ok { "bridged".into() } else { "degraded".into() },
                online: ok,
                host_proxy_port: Some(p.port),
                summary: if ok {
                    format!("外网正常 · 代理 :{}", p.port)
                } else {
                    format!("舱内外网检查未通过 · 代理 :{}", p.port)
                },
            }
        }
        None => {
            let ok = check_guest_outer_net(target, None);
            NetworkState {
                cabin: cabin_name.to_string(),
                mode: if ok { "direct".into() } else { "degraded".into() },
                online: ok,
                host_proxy_port: None,
                summary: if ok {
                    "外网正常 · 直连".into()
                } else {
                    "舱内外网检查未通过 · 直连".into()
                },
            }
        }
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
    if state.online {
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

fn check_guest_outer_net(target: &SshTarget, proxy_port: Option<u16>) -> bool {
    let cmd = match proxy_port {
        Some(p) => format!(
            "curl -sI --suppress-connect-headers --max-time 6 -x http://127.0.0.1:{p} https://www.google.com"
        ),
        None => "curl -sI --noproxy '*' --max-time 6 https://www.google.com".to_string(),
    };
    target
        .exec(&cmd)
        .map(|o| o.exit_code == 0 && o.stdout.starts_with("HTTP/"))
        .unwrap_or(false)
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
