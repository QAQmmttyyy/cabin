use crate::config::{CabinPaths, GlobalConfig};
use crate::error::{CabinError, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const EMBEDDED_SKILL_MD: &str = include_str!("../../../skills/cabin/SKILL.md");

#[derive(Debug, Clone, Serialize)]
pub struct SkillTargetStatus {
    pub id: String,
    pub name: String,
    pub path: String,
    pub installed: bool,
    pub up_to_date: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapStep {
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapReport {
    pub ok: bool,
    pub steps: Vec<BootstrapStep>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpClientStatus {
    pub id: String,
    pub name: String,
    pub category: String,
    pub installed: bool,
    pub configured: bool,
    pub config_path: String,
    pub supports_auto_config: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpProbeResult {
    pub ok: bool,
    pub binary_path: String,
    pub server_version: String,
    pub protocol_version: String,
    pub tool_count: usize,
    pub resource_count: usize,
    pub prompt_count: usize,
    pub latency_ms: u64,
    pub error: Option<String>,
}

pub fn resolve_cabin_bin() -> String {
    if let Ok(home) = std::env::var("HOME") {
        let preferred = PathBuf::from(&home).join(".local/bin/cabin");
        if preferred.exists() {
            return preferred.to_string_lossy().to_string();
        }
    }
    if let Ok(out) = Command::new("which").arg("cabin").output() {
        if out.status.success() {
            let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !p.is_empty() {
                return p;
            }
        }
    }
    "cabin".into()
}

fn home_dir() -> Result<PathBuf> {
    let h = std::env::var("HOME")
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::NotFound, "HOME 未设置"))?;
    Ok(PathBuf::from(h))
}

fn cmd_exists(cmd: &str) -> bool {
    let path_env = format!(
        "{}/.local/bin:{}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:{}",
        std::env::var("HOME").unwrap_or_default(),
        std::env::var("HOME").unwrap_or_default(),
        std::env::var("PATH").unwrap_or_default()
    );
    Command::new("which")
        .env("PATH", path_env)
        .arg(cmd)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn json_has_cabin_mcp(path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    val.get("mcpServers")
        .and_then(|m| m.get("cabin"))
        .is_some()
}

fn toml_has_cabin_mcp(path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    raw.contains("[mcp_servers.cabin]")
}

/// 扫描本机已安装的主流 AI Agent / IDE，并返回真实 MCP 接入状态
pub fn detect_mcp_clients() -> Result<Vec<McpClientStatus>> {
    let home = home_dir()?;
    let claude_code_cfg = home.join(".claude.json");
    let cursor_cfg = home.join(".cursor/mcp.json");
    let claude_desktop_cfg =
        home.join("Library/Application Support/Claude/claude_desktop_config.json");
    let codex_cfg = home.join(".codex/config.toml");

    let claude_code_installed = home.join(".claude").exists() || claude_code_cfg.exists() || cmd_exists("claude");
    let cursor_installed = Path::new("/Applications/Cursor.app").exists() || home.join(".cursor").exists();
    let claude_desktop_installed =
        Path::new("/Applications/Claude.app").exists() || claude_desktop_cfg.exists();
    let codex_installed = home.join(".codex").exists() || cmd_exists("codex");

    Ok(vec![
        McpClientStatus {
            id: "claude-code".into(),
            name: "Claude Code".into(),
            category: "CLI Agent".into(),
            installed: claude_code_installed,
            configured: json_has_cabin_mcp(&claude_code_cfg),
            config_path: claude_code_cfg.to_string_lossy().to_string(),
            supports_auto_config: true,
            detail: "通过 stdio MCP 接入全部计算舱工具、桌面视觉截屏与资源订阅".into(),
        },
        McpClientStatus {
            id: "cursor".into(),
            name: "Cursor".into(),
            category: "AI IDE".into(),
            installed: cursor_installed,
            configured: json_has_cabin_mcp(&cursor_cfg),
            config_path: cursor_cfg.to_string_lossy().to_string(),
            supports_auto_config: true,
            detail: "写入 ~/.cursor/mcp.json 后，Composer / Agent 可直接调度计算舱".into(),
        },
        McpClientStatus {
            id: "claude-desktop".into(),
            name: "Claude Desktop".into(),
            category: "桌面应用".into(),
            installed: claude_desktop_installed,
            configured: json_has_cabin_mcp(&claude_desktop_cfg),
            config_path: claude_desktop_cfg.to_string_lossy().to_string(),
            supports_auto_config: true,
            detail: "标准 macOS MCP 配置，重启 Claude Desktop 生效".into(),
        },
        McpClientStatus {
            id: "codex".into(),
            name: "Codex".into(),
            category: "CLI Agent".into(),
            installed: codex_installed,
            configured: toml_has_cabin_mcp(&codex_cfg),
            config_path: codex_cfg.to_string_lossy().to_string(),
            supports_auto_config: true,
            detail: "自动写入 ~/.codex/config.toml 的 [mcp_servers.cabin] 段落".into(),
        },
    ])
}

/// 一键为目标客户端安全写入或移除 Cabin MCP 配置（完整保留原有其它 MCP Server 配置）
pub fn configure_mcp_client(client_id: &str, enable: bool) -> Result<McpClientStatus> {
    let home = home_dir()?;
    let bin = resolve_cabin_bin();

    match client_id {
        "claude-code" => {
            let path = home.join(".claude.json");
            upsert_json_mcp_server(&path, &bin, enable)?;
        }
        "cursor" => {
            let path = home.join(".cursor/mcp.json");
            upsert_json_mcp_server(&path, &bin, enable)?;
        }
        "claude-desktop" => {
            let path = home.join("Library/Application Support/Claude/claude_desktop_config.json");
            upsert_json_mcp_server(&path, &bin, enable)?;
        }
        "codex" => {
            let path = home.join(".codex/config.toml");
            upsert_codex_toml(&path, &bin, enable)?;
        }
        other => {
            return Err(CabinError::InvalidArgument(format!(
                "不支持自动配置的客户端: {other}"
            )));
        }
    }

    let list = detect_mcp_clients()?;
    list.into_iter()
        .find(|c| c.id == client_id)
        .ok_or_else(|| CabinError::NotFound(client_id.to_string()))
}

fn upsert_json_mcp_server(path: &Path, bin: &str, enable: bool) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut root: Value = if path.exists() {
        let raw = fs::read_to_string(path)?;
        if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw)?
        }
    } else {
        json!({})
    };

    let Some(obj) = root.as_object_mut() else {
        return Err(CabinError::InvalidArgument(format!(
            "配置文件格式异常（非 JSON 对象）: {}",
            path.display()
        )));
    };

    if enable {
        let servers = obj.entry("mcpServers").or_insert_with(|| json!({}));
        if let Some(map) = servers.as_object_mut() {
            map.insert(
                "cabin".into(),
                json!({
                    "command": bin,
                    "args": ["mcp"]
                }),
            );
        }
    } else if let Some(map) = obj.get_mut("mcpServers").and_then(|v| v.as_object_mut()) {
        map.remove("cabin");
    }

    let tmp = path.with_extension("cabin.tmp");
    let content = serde_json::to_string_pretty(&root)?;
    fs::write(&tmp, format!("{content}\n"))?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn upsert_codex_toml(path: &Path, bin: &str, enable: bool) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let existing = if path.exists() {
        fs::read_to_string(path)?
    } else {
        String::new()
    };

    // 移除旧的 [mcp_servers.cabin] 段落
    let mut kept_lines: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in existing.lines() {
        let trimmed = line.trim();
        if trimmed == "[mcp_servers.cabin]" {
            skipping = true;
            continue;
        }
        if skipping && trimmed.starts_with('[') && trimmed.ends_with(']') {
            skipping = false;
        }
        if !skipping {
            kept_lines.push(line);
        }
    }

    let mut out = kept_lines.join("\n").trim_end().to_string();
    if enable {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!(
            "[mcp_servers.cabin]\ncommand = \"{}\"\nargs = [\"mcp\"]\n",
            bin.replace('\\', "\\\\").replace('"', "\\\"")
        ));
    } else if !out.is_empty() {
        out.push('\n');
    }

    let tmp = path.with_extension("cabin.tmp");
    fs::write(&tmp, out)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

/// 真实拉起 `cabin mcp` 子进程完成端到端 JSON-RPC 2.0 握手验证（initialize + tools + resources + prompts）
pub fn test_mcp_stdio() -> McpProbeResult {
    test_mcp_stdio_at(resolve_cabin_bin())
}

pub fn test_mcp_stdio_at(bin: String) -> McpProbeResult {
    let t0 = Instant::now();

    let mut result = McpProbeResult {
        ok: false, binary_path: bin, server_version: String::new(), protocol_version: String::new(),
        tool_count: 0, resource_count: 0, prompt_count: 0, latency_ms: 0, error: None,
    };
    let child = Command::new(&result.binary_path)
        .arg("mcp")
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    match child {
        Err(e) => result.error = Some(format!("无法启动 MCP 进程: {e}")),
        Ok(mut child) => match probe_exchange(&mut child, t0 + Duration::from_secs(5), &mut result) {
            Ok(true) => result.ok = true,
            Ok(false) => result.error = Some(INCOMPLETE.into()),
            Err(message) => {
                // The leader is still unreaped, even when only a wrapper's worker
                // holds stdout. Never signal a running client's process group.
                unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
                let _ = child.wait();
                result.error = Some(message.into());
            }
        },
    }
    result.latency_ms = t0.elapsed().as_millis() as u64;
    result
}

const INCOMPLETE: &str = "MCP 握手响应不完整，请检查命令行版本后重试。";
const PROBE_TIMEOUT: &str = "MCP 连接测试超时，请检查命令行入口后重试。";

fn probe_exchange(child: &mut std::process::Child, deadline: Instant, result: &mut McpProbeResult) -> std::result::Result<bool, &'static str> {
    let mut stdin = child.stdin.take().ok_or(INCOMPLETE)?;
    let mut stdout = child.stdout.take().ok_or(INCOMPLETE)?;

    let reqs = [
        concat!(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"cabin-probe","version":""#,
                env!("CARGO_PKG_VERSION"), r#""}}}"#),
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        r#"{"jsonrpc":"2.0","id":3,"method":"resources/list"}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"prompts/list"}"#,
    ];

    writeln!(stdin, "{}", reqs[0]).map_err(|_| INCOMPLETE)?;
    let mut pending = Some(stdin);
    let mut fd = libc::pollfd { fd: stdout.as_raw_fd(), events: libc::POLLIN, revents: 0 };
    let mut buf = [0; 16384];
    let mut total = 0;
    let mut line = Vec::new();
    let mut seen = [false; 4];
    loop {
        if Instant::now() >= deadline { return Err(PROBE_TIMEOUT); }
        // Only this thread reads stdout. Do not wait for EOF or a newline indefinitely.
        let ready = unsafe { libc::poll(&mut fd, 1, 50) };
        if ready == 0 || (ready < 0 && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted) { continue; }
        if ready < 0 { return Err(INCOMPLETE); }
        let n = stdout.read(&mut buf).map_err(|_| INCOMPLETE)?;
        if n == 0 { break; }
        total += n;
        if total > 1024 * 1024 { return Err("MCP 响应过大，已停止本次测试。请检查命令行入口。"); }
        for part in buf[..n].split_inclusive(|&b| b == b'\n') {
            line.extend_from_slice(part);
            if !part.ends_with(b"\n") { continue; }
            let v: Value = serde_json::from_slice(&line).map_err(|_| INCOMPLETE)?;
            line.clear();
            let id = v["id"].as_u64().filter(|id| (1..=4).contains(id)).ok_or(INCOMPLETE)? as usize;
            if v["jsonrpc"] != "2.0" || v.get("error").is_some() || seen[id-1] || (id != 1 && pending.is_some()) { return Err(INCOMPLETE); }
            seen[id-1] = true;
            let reply = &v["result"];
            if id == 1 {
                if reply["serverInfo"]["name"] != "cabin" || reply["protocolVersion"] != "2025-03-26" { return Err(INCOMPLETE); }
                result.server_version = reply["serverInfo"]["version"].as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b)))
                    .ok_or(INCOMPLETE)?.to_owned();
                result.protocol_version = "2025-03-26".into();
                let mut stdin = pending.take().ok_or(INCOMPLETE)?;
                for req in &reqs[1..] { writeln!(stdin, "{req}").map_err(|_| INCOMPLETE)?; }
            } else {
                let (key, count) = match id {
                    2 => ("tools", &mut result.tool_count),
                    3 => ("resources", &mut result.resource_count),
                    _ => ("prompts", &mut result.prompt_count),
                };
                *count = reply[key].as_array().filter(|items| !items.is_empty() && items.iter().all(|item| {
                    item["name"].as_str().is_some_and(|s| !s.is_empty())
                })).ok_or(INCOMPLETE)?.len();
            }
        }
    }
    if !line.is_empty() || !seen.into_iter().all(|s| s) { return Err(INCOMPLETE); }
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|_| INCOMPLETE)? { return Ok(status.success()); }
        std::thread::sleep(Duration::from_millis(10));
    }
    Err(PROBE_TIMEOUT)
}

pub fn embedded_skill_markdown() -> &'static str {
    EMBEDDED_SKILL_MD
}

fn inspect_skill_file(path: &Path) -> (bool, bool) {
    let Ok(existing) = fs::read_to_string(path) else {
        return (false, false);
    };
    (true, existing.trim() == EMBEDDED_SKILL_MD.trim())
}

/// 扫描常见 Agent Skill 目录中的 Cabin Skill 安装与同步状态
pub fn detect_skill_targets() -> Result<Vec<SkillTargetStatus>> {
    let home = home_dir()?;
    let mut specs = vec![
        (
            "agents-standard",
            "通用 Agent Skills 目录",
            home.join(".agents/skills/cabin/SKILL.md"),
            "Open Agent Skills 通用路径（Claude Code / Codex / OpenCode / Pi 等跨工具共享）",
        ),
        (
            "claude-skills",
            "Claude Code Skills",
            home.join(".claude/skills/cabin/SKILL.md"),
            "Claude Code 用户级自定义技能目录",
        ),
        (
            "pi-skills",
            "Pi Agent Skills",
            home.join(".pi/agent/skills/cabin/SKILL.md"),
            "Pi 编码代理本地技能目录",
        ),
    ];
    let fly = home.join(".flyagent/skills/cabin");
    if fly.join("SKILL.md").is_file() || fly.join("mcp.json").is_file() {
        specs.push(("flyagent-skills", "FlyAgent Skills", fly.join("SKILL.md"), "更新已有的 Cabin 操作指南，不更改 MCP 配置"));
    }

    Ok(specs
        .into_iter()
        .map(|(id, name, path, detail)| {
            let (installed, up_to_date) = inspect_skill_file(&path);
            SkillTargetStatus {
                id: id.into(),
                name: name.into(),
                path: path.to_string_lossy().to_string(),
                installed,
                up_to_date,
                detail: detail.into(),
            }
        })
        .collect())
}

fn write_skill_to_file(path: &Path, replace: bool) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    use std::io::Write;
    let tmp = path.with_extension(format!("md.{}.tmp", std::process::id()));
    let mut file = fs::File::create_new(&tmp)?;
    let result = file.write_all(EMBEDDED_SKILL_MD.as_bytes()).and_then(|_| {
        if replace { return fs::rename(&tmp, path); }
        // Bootstrap is create-only. Never overwrite a guide that appeared concurrently.
        match fs::hard_link(&tmp, path) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && path.is_file() => Ok(()),
            other => other,
        }
    });
    if !replace || result.is_err() { let _ = fs::remove_file(&tmp); }
    Ok(result?)
}

/// 将内嵌的最新 Cabin SKILL.md 安装到指定目标（target_id = "all" 或具体目录 id）
pub fn install_cabin_skill(target_id: &str) -> Result<Vec<SkillTargetStatus>> {
    let targets = detect_skill_targets()?;
    if target_id == "all" {
        for t in &targets {
            write_skill_to_file(Path::new(&t.path), true)?;
        }
        return detect_skill_targets();
    }
    let Some(found) = targets.iter().find(|t| t.id == target_id) else {
        return Err(CabinError::InvalidArgument(format!(
            "未知的 Skill 安装目标: {target_id}"
        )));
    };
    write_skill_to_file(Path::new(&found.path), true)?;
    detect_skill_targets()
}

pub fn install_cabin_skill_to_dir(dir: &Path) -> Result<PathBuf> {
    let dest = dir.join("SKILL.md");
    write_skill_to_file(&dest, true)?;
    Ok(dest)
}

/// 新机器一键初装自举：准备 ~/.cabin 目录、安装通用 Skill、缺失时生成独立免密 SSH 私钥
pub fn bootstrap_host_env() -> Result<BootstrapReport> {
    let mut steps = Vec::new();
    let paths = CabinPaths::resolve()?;
    match paths.ensure_dirs() {
        Ok(()) => steps.push(BootstrapStep {
            id: "home_dirs".into(),
            label: "初始化 Cabin 本地数据与收件箱目录".into(),
            ok: true,
            detail: paths.root.to_string_lossy().to_string(),
        }),
        Err(e) => steps.push(BootstrapStep {
            id: "home_dirs".into(),
            label: "初始化 Cabin 本地数据与收件箱目录".into(),
            ok: false,
            detail: e.to_string(),
        }),
    }

    // 2. Respect explicit paths. Only generate Cabin's own identity.
    let home = home_dir()?;
    let config = GlobalConfig::load(&paths)?;
    if let Some(key) = config.effective_ssh_key(&paths) {
        let ok = Path::new(&key).is_file();
        steps.push(BootstrapStep {
            id: "ssh_key".into(),
            label: "本机连接密钥".into(),
            ok,
            detail: if ok { format!("已就绪（{key}）") } else { format!("请检查已配置的私钥路径：{key}") },
        });
    } else {
        let key_path = paths.root.join("id_ed25519");
        if key_path.is_symlink() || key_path.with_extension("pub").is_symlink() || key_path.with_extension("pub").exists() {
            return Err(CabinError::InvalidArgument("检测到已有密钥文件，请检查后再初始化，未覆盖原文件。".into()));
        }
        let gen = Command::new("ssh-keygen")
            .stdin(std::process::Stdio::null())
            .args([
                "-t",
                "ed25519",
                "-N",
                "",
                "-C",
                "cabin-local",
                "-f",
                &key_path.to_string_lossy(),
            ])
            .output();
        match gen {
            Ok(out) if out.status.success() => steps.push(BootstrapStep {
                id: "ssh_key".into(),
                label: "免密 SSH 私钥".into(),
                ok: true,
                detail: format!("已自动生成（{}）", key_path.display()),
            }),
            Ok(out) => steps.push(BootstrapStep {
                id: "ssh_key".into(),
                label: "免密 SSH 私钥".into(),
                ok: false,
                detail: String::from_utf8_lossy(&out.stderr).trim().to_string(),
            }),
            Err(e) => steps.push(BootstrapStep {
                id: "ssh_key".into(),
                label: "免密 SSH 私钥".into(),
                ok: false,
                detail: e.to_string(),
            }),
        }
    }

    // 3. 安装通用 Agent Skill（~/.agents/skills/cabin/SKILL.md）以及已存在的 ~/.pi/agent/skills
    let mut guides = vec![home.join(".agents/skills/cabin/SKILL.md")];
    if home.join(".pi/agent").exists() {
        guides.push(home.join(".pi/agent/skills/cabin/SKILL.md"));
    }
    let result = guides.iter().try_for_each(|path| write_skill_to_file(path, false));
    steps.push(BootstrapStep {
        id: "skill".into(),
        label: "准备 Cabin 使用指南".into(),
        ok: result.is_ok(),
        detail: match result {
            Err(e) => e.to_string(),
            Ok(()) if guides.iter().any(|p| !inspect_skill_file(p).1) =>
                "已保留不同版本或自定义指南，可在「Agent 与 MCP」中单独更新。".into(),
            Ok(()) => "使用指南已就绪".into(),
        },
    });

    // 4. 校验 CLI 二进制
    let bin = resolve_cabin_bin();
    let cli_ok = Path::new(&bin).exists() || cmd_exists("cabin");
    steps.push(BootstrapStep {
        id: "cli".into(),
        label: "CLI 与本地 MCP 服务入口".into(),
        ok: cli_ok,
        detail: if cli_ok {
            format!("已就绪（{bin}）")
        } else {
            "未找到命令行。请在「Agent 与 MCP」中安装，或手动安装到 ~/.local/bin/cabin。".into()
        },
    });

    let all_ok = steps.iter().all(|s| s.ok);
    Ok(BootstrapReport { ok: all_ok, steps })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_mcp_upsert_preserves_other_servers() {
        let p = std::env::temp_dir().join(format!("cabin-mcp-cfg-{}.json", std::process::id()));
        fs::write(
            &p,
            r#"{"theme":"dark","mcpServers":{"other":{"command":"foo","args":[]}}}"#,
        )
        .expect("write");

        upsert_json_mcp_server(&p, "/usr/local/bin/cabin", true).expect("enable");
        let v: Value = serde_json::from_str(&fs::read_to_string(&p).expect("read")).expect("json");
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["other"]["command"], "foo");
        assert_eq!(v["mcpServers"]["cabin"]["command"], "/usr/local/bin/cabin");

        upsert_json_mcp_server(&p, "/usr/local/bin/cabin", false).expect("disable");
        let v2: Value = serde_json::from_str(&fs::read_to_string(&p).expect("read")).expect("json");
        assert!(v2["mcpServers"].get("cabin").is_none());
        assert_eq!(v2["mcpServers"]["other"]["command"], "foo");
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn codex_toml_upsert_is_idempotent() {
        let p = std::env::temp_dir().join(format!("cabin-codex-{}.toml", std::process::id()));
        fs::write(&p, "model = \"gpt-5\"\n").expect("write");
        upsert_codex_toml(&p, "/opt/cabin", true).expect("enable");
        let s1 = fs::read_to_string(&p).expect("read");
        assert!(s1.contains("model = \"gpt-5\""));
        assert!(s1.contains("[mcp_servers.cabin]"));

        upsert_codex_toml(&p, "/opt/cabin", false).expect("disable");
        let s2 = fs::read_to_string(&p).expect("read");
        assert!(s2.contains("model = \"gpt-5\""));
        assert!(!s2.contains("[mcp_servers.cabin]"));
        let _ = fs::remove_file(&p);
    }
}
