use crate::error::Result;
use crate::manager::{CabinManager, CreateCabinRequest};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::Path;

const PROTOCOL_VERSION: &str = "2024-11-05";

pub fn serve_stdio(manager: &CabinManager) -> Result<()> {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();

    for line in stdin.lock().lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                });
                writeln!(out, "{err}")?;
                out.flush()?;
                continue;
            }
        };

        if let Some(resp) = handle_request(manager, &req) {
            writeln!(out, "{resp}")?;
            out.flush()?;
        }
    }
    Ok(())
}

pub fn handle_request(manager: &CabinManager, req: &Value) -> Option<Value> {
    // 通知类消息（无 id）按 JSON-RPC 规范不回包
    let id = req.get("id").cloned()?;
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(Value::Null);

    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "cabin",
                "version": env!("CARGO_PKG_VERSION")
            }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => handle_tool_call(manager, &params),
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            }));
        }
    };

    match result {
        Ok(val) => Some(json!({ "jsonrpc": "2.0", "id": id, "result": val })),
        Err(msg) => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "content": [{ "type": "text", "text": msg }],
                "isError": true
            }
        })),
    }
}

pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "cabin_doctor",
            "description": "检查宿主机虚拟化底座（Tart）、活跃计算舱配额与可用黄金镜像列表。",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "cabin_list",
            "description": "列出所有已创建的隔离计算舱及其运行状态、IP、资源与快照信息。",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "cabin_create",
            "description": "按配方创建一个硬件四隔离（键鼠/屏幕/音频/剪贴板均与宿主机隔离）的独立计算舱。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "计算舱名称，如 chatfly-dev" },
                    "blueprint": { "type": "string", "description": "配方：macos-gui-audio 或 macos-dev", "default": "macos-gui-audio" },
                    "base_image": { "type": "string", "description": "可选：显式指定基础底座镜像名" },
                    "cpu": { "type": "integer", "description": "CPU 核数" },
                    "memory_mb": { "type": "integer", "description": "内存 MB（如 4096 或 6144）" },
                    "project": { "type": "string", "description": "关联项目名" }
                }
            }
        },
        {
            "name": "cabin_start",
            "description": "静默启动指定计算舱（绝不抢宿主机鼠标、键盘、音频和剪贴板），并等待 SSH 就绪。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "auto_switch": { "type": "boolean", "description": "达到活跃上限时是否自动停止其他舱再切换", "default": true },
                    "wait_secs": { "type": "integer", "default": 90 }
                }
            }
        },
        {
            "name": "cabin_stop",
            "description": "优雅停止计算舱，彻底释放宿主机内存与活跃配额。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_snapshot",
            "description": "在执行高风险改动前，为计算舱打一个秒级 APFS 写时复制快照。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "tag"],
                "properties": {
                    "name": { "type": "string" },
                    "tag": { "type": "string", "description": "快照标签，如 before-refactor" },
                    "note": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_rollback",
            "description": "将计算舱秒级回滚到指定快照状态。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "tag"],
                "properties": {
                    "name": { "type": "string" },
                    "tag": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_exec",
            "description": "在隔离计算舱内部执行 shell 命令（支持 SSH Agent 转发以安全访问 Git）。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "command"],
                "properties": {
                    "name": { "type": "string" },
                    "command": { "type": "string" },
                    "forward_agent": { "type": "boolean", "default": false }
                }
            }
        },
        {
            "name": "cabin_dispatch",
            "description": "向舱内驻留 Agent（默认 pi -p）派发自然语言任务并返回执行结果。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "prompt"],
                "properties": {
                    "name": { "type": "string" },
                    "prompt": { "type": "string" },
                    "workdir": { "type": "string" },
                    "agent_cmd": { "type": "string", "description": "自定义舱内 Agent 命令，默认 pi -p" }
                }
            }
        },
        {
            "name": "cabin_screen",
            "description": "零打扰抓取舱内桌面 PNG 预览截图到宿主机 ~/.cabin/previews/<name>.png（绝不抢焦点）。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_pull",
            "description": "把舱内构建产物（如 .dmg / 测试报告 / 截图）提取到宿主机收件箱 ~/.cabin/artifacts/<name>/。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "remote_path"],
                "properties": {
                    "name": { "type": "string" },
                    "remote_path": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_open",
            "description": "呼出 macOS 原生屏幕共享窗口，方便人类随时手工接管该计算舱桌面。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_check",
            "description": "检测运行中计算舱内部的全部依赖环境（屏幕共享 VNC、Git、Node、Rust、pi Agent、BlackHole 虚拟声卡等）。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_net_sync",
            "description": "将宿主机代理网络透明桥接到计算舱内，使舱内浏览器与命令行与宿主机同样访问外网（Google/GitHub 等）。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_delete",
            "description": "删除计算舱及其全部快照，彻底回收磁盘空间。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        }
    ])
}

fn handle_tool_call(manager: &CabinManager, params: &Value) -> std::result::Result<Value, String> {
    let tool = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing tool name".to_string())?;
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let payload: Value = match tool {
        "cabin_doctor" => serde_json::to_value(manager.doctor().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?,
        "cabin_list" => serde_json::to_value(manager.list().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?,
        "cabin_create" => {
            let name = req_str(&args, "name")?;
            let blueprint = args
                .get("blueprint")
                .and_then(|v| v.as_str())
                .unwrap_or("macos-gui-audio")
                .to_string();
            let req = CreateCabinRequest {
                name,
                blueprint,
                base_image: opt_str(&args, "base_image"),
                cpu: opt_u32(&args, "cpu"),
                memory_mb: opt_u32(&args, "memory_mb"),
                ssh_user: opt_str(&args, "ssh_user"),
                ssh_key: opt_str(&args, "ssh_key"),
                project: opt_str(&args, "project"),
                mounts: vec![],
                isolate_audio: true,
                isolate_clipboard: true,
            };
            serde_json::to_value(manager.create(req).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        "cabin_start" => {
            let name = req_str(&args, "name")?;
            let auto_switch = args
                .get("auto_switch")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let wait_secs = args.get("wait_secs").and_then(|v| v.as_u64()).unwrap_or(90);
            serde_json::to_value(
                manager
                    .start(&name, auto_switch, wait_secs)
                    .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?
        }
        "cabin_stop" => {
            let name = req_str(&args, "name")?;
            serde_json::to_value(manager.stop(&name).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        "cabin_snapshot" => {
            let name = req_str(&args, "name")?;
            let tag = req_str(&args, "tag")?;
            let note = opt_str(&args, "note");
            serde_json::to_value(
                manager
                    .snapshot(&name, &tag, note)
                    .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?
        }
        "cabin_rollback" => {
            let name = req_str(&args, "name")?;
            let tag = req_str(&args, "tag")?;
            serde_json::to_value(manager.rollback(&name, &tag).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        "cabin_exec" => {
            let name = req_str(&args, "name")?;
            let cmd = req_str(&args, "command")?;
            let forward_agent = args
                .get("forward_agent")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            serde_json::to_value(
                manager
                    .exec(&name, &cmd, forward_agent)
                    .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?
        }
        "cabin_dispatch" => {
            let name = req_str(&args, "name")?;
            let prompt = req_str(&args, "prompt")?;
            let workdir = opt_str(&args, "workdir");
            let agent_cmd = opt_str(&args, "agent_cmd");
            serde_json::to_value(
                manager
                    .dispatch(&name, &prompt, workdir.as_deref(), agent_cmd.as_deref())
                    .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?
        }
        "cabin_screen" => {
            let name = req_str(&args, "name")?;
            let path = manager.screen(&name, None).map_err(|e| e.to_string())?;
            json!({ "preview_path": path.to_string_lossy() })
        }
        "cabin_pull" => {
            let name = req_str(&args, "name")?;
            let remote_path = req_str(&args, "remote_path")?;
            let local_dest = opt_str(&args, "local_dest");
            let path = manager
                .pull(&name, &remote_path, local_dest.as_deref().map(Path::new))
                .map_err(|e| e.to_string())?;
            json!({ "local_path": path.to_string_lossy() })
        }
        "cabin_open" => {
            let name = req_str(&args, "name")?;
            let url = manager.open_desktop(&name).map_err(|e| e.to_string())?;
            json!({ "opened": url })
        }
        "cabin_check" => {
            let name = req_str(&args, "name")?;
            serde_json::to_value(manager.probe_guest(&name).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        "cabin_net_sync" => {
            let name = req_str(&args, "name")?;
            serde_json::to_value(manager.sync_network(&name).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        "cabin_delete" => {
            let name = req_str(&args, "name")?;
            manager.delete(&name).map_err(|e| e.to_string())?;
            json!({ "deleted": name })
        }
        other => return Err(format!("Unknown tool: {other}")),
    };

    let pretty = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    Ok(json!({
        "content": [{ "type": "text", "text": pretty }]
    }))
}

fn req_str(args: &Value, key: &str) -> std::result::Result<String, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing required string argument: {key}"))
}

fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn opt_u32(args: &Value, key: &str) -> Option<u32> {
    args.get(key)
        .and_then(|v| v.as_u64())
        .and_then(|n| u32::try_from(n).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_definitions_are_valid_and_complete() {
        let tools = tool_definitions();
        let arr = tools.as_array().expect("tools array");
        assert!(arr.len() >= 12);
        let names: Vec<&str> = arr
            .iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
            .collect();
        for expected in [
            "cabin_doctor",
            "cabin_list",
            "cabin_create",
            "cabin_start",
            "cabin_stop",
            "cabin_snapshot",
            "cabin_rollback",
            "cabin_exec",
            "cabin_dispatch",
            "cabin_screen",
            "cabin_pull",
            "cabin_open",
            "cabin_delete",
        ] {
            assert!(names.contains(&expected), "missing tool {expected}");
        }
    }
}
