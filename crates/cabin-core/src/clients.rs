use crate::error::{CabinError, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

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
    let bin = resolve_cabin_bin();
    let t0 = Instant::now();

    let mut child = match Command::new(&bin)
        .arg("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            return McpProbeResult {
                ok: false,
                binary_path: bin,
                protocol_version: String::new(),
                tool_count: 0,
                resource_count: 0,
                prompt_count: 0,
                latency_ms: t0.elapsed().as_millis() as u64,
                error: Some(format!("无法启动 MCP 进程: {e}")),
            };
        }
    };

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        return McpProbeResult {
            ok: false,
            binary_path: bin,
            protocol_version: String::new(),
            tool_count: 0,
            resource_count: 0,
            prompt_count: 0,
            latency_ms: t0.elapsed().as_millis() as u64,
            error: Some("无法打开 stdin 管道".into()),
        };
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        return McpProbeResult {
            ok: false,
            binary_path: bin,
            protocol_version: String::new(),
            tool_count: 0,
            resource_count: 0,
            prompt_count: 0,
            latency_ms: t0.elapsed().as_millis() as u64,
            error: Some("无法打开 stdout 管道".into()),
        };
    };

    let reqs = [
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"cabin-probe","version":"0.1.0"}}}"#,
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        r#"{"jsonrpc":"2.0","id":3,"method":"resources/list"}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"prompts/list"}"#,
    ];

    for r in reqs {
        if writeln!(stdin, "{r}").is_err() {
            break;
        }
    }
    let _ = stdin.flush();
    drop(stdin);

    let reader = BufReader::new(stdout);
    let mut protocol_version = String::new();
    let mut tool_count = 0usize;
    let mut resource_count = 0usize;
    let mut prompt_count = 0usize;

    for line in reader.lines().map_while(std::result::Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = v.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
        match id {
            1 => {
                protocol_version = v["result"]["protocolVersion"]
                    .as_str()
                    .unwrap_or("")
                    .to_string();
            }
            2 => {
                tool_count = v["result"]["tools"]
                    .as_array()
                    .map(|a| a.len())
                    .unwrap_or(0);
            }
            3 => {
                resource_count = v["result"]["resources"]
                    .as_array()
                    .map(|a| a.len())
                    .unwrap_or(0);
            }
            4 => {
                prompt_count = v["result"]["prompts"]
                    .as_array()
                    .map(|a| a.len())
                    .unwrap_or(0);
            }
            _ => {}
        }
    }

    let _ = child.wait();
    let latency_ms = t0.elapsed().as_millis() as u64;
    let ok = !protocol_version.is_empty() && tool_count > 0;
    McpProbeResult {
        ok,
        binary_path: bin,
        protocol_version,
        tool_count,
        resource_count,
        prompt_count,
        latency_ms,
        error: if ok {
            None
        } else {
            Some("MCP 握手响应不完整，请确认 cabin CLI 已更新到最新版本".into())
        },
    }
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
