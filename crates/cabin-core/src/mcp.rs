use crate::error::Result;
use crate::manager::{CabinManager, CreateCabinRequest};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::Path;
use std::time::Instant;

const SUPPORTED_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";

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

fn negotiate_protocol_version(params: &Value) -> &'static str {
    if let Some(req_ver) = params.get("protocolVersion").and_then(|v| v.as_str()) {
        for &v in SUPPORTED_VERSIONS {
            if v == req_ver {
                return v;
            }
        }
    }
    DEFAULT_PROTOCOL_VERSION
}

pub fn handle_request(manager: &CabinManager, req: &Value) -> Option<Value> {
    // 通知类消息（无 id，如 notifications/initialized）按 JSON-RPC 2.0 规范不回包
    let id = req.get("id").cloned()?;
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(Value::Null);

    let result = match method {
        "initialize" => {
            let ver = negotiate_protocol_version(&params);
            Ok(json!({
                "protocolVersion": ver,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "cabin",
                    "title": "Cabin Isolated macOS Compute Engine",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Cabin 为 AI Agent 提供硬件隔离的独立 macOS 计算舱（键鼠、屏幕、音频、剪贴板均与宿主机隔离）。可通过 tools 创建/启停/执行命令/快照回滚/视觉截屏，并通过 resources 读取实时状态与审计日志。"
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => handle_tool_call(manager, &params),
        "resources/list" => Ok(json!({ "resources": resource_definitions(manager) })),
        "resources/templates/list" => Ok(json!({ "resourceTemplates": resource_templates() })),
        "resources/read" => handle_resource_read(manager, &params),
        "prompts/list" => Ok(json!({ "prompts": prompt_definitions() })),
        "prompts/get" => handle_prompt_get(&params),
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
        Err(msg) => {
            // 按 MCP 规范：tools/call 错误走 tool isError，协议级错误走 JSON-RPC error
            if method == "tools/call" {
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": msg }],
                        "isError": true
                    }
                }))
            } else {
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32602, "message": msg }
                }))
            }
        }
    }
}

pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "cabin_doctor",
            "description": "检查宿主机虚拟化底座（Tart）、活跃计算舱配额、磁盘空间与可用黄金镜像列表。",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "cabin_list",
            "description": "列出所有已创建的隔离计算舱及其运行状态、IP、资源配额与快照列表。",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "cabin_create",
            "description": "创建一个硬件四隔离（键鼠/屏幕/音频/剪贴板均与宿主机隔离）的独立 macOS 计算舱。若省略 blueprint 和 base_image，系统会自动选择最佳场景模板与可用 macOS 镜像。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "计算舱名称，仅支持字母/数字/连字符/下划线，如 chatfly-dev" },
                    "blueprint": { "type": "string", "description": "场景模板（可选，默认 macos-gui-audio）：macos-gui-audio=桌面应用与音频测试(2C/4GB)；macos-dev=通用代码研发(4C/6GB)", "default": "macos-gui-audio" },
                    "base_image": { "type": "string", "description": "可选：显式指定系统镜像名（通常留空自动匹配最佳可用镜像；可先读 cabin://blueprints 查看本机镜像）" },
                    "cpu": { "type": "integer", "description": "CPU 核数（可选，默认随场景模板）" },
                    "memory_mb": { "type": "integer", "description": "内存 MB（可选，如 4096）" },
                    "project": { "type": "string", "description": "关联项目名（可选）" }
                }
            }
        },
        {
            "name": "cabin_start",
            "description": "静默启动指定计算舱（不抢宿主机键鼠、音频和剪贴板），自动挂载共享收件箱并桥接宿主机外网。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "auto_switch": { "type": "boolean", "description": "默认不切换。仅限单舱配额且用户明确同意停止当前唯一运行的受管计算舱时传 true，切换会中断其中的任务。多舱或外部虚拟机不自动停止。", "default": false },
                    "wait_secs": { "type": "integer", "default": 90 },
                    "allow_proxy_risk": { "type": "boolean", "description": "代理可达时无需设置。仅在代理不可达且已明确同意继续启动时设为 true，不跳过运行期连接检查。", "default": false }
                }
            }
        },
        {
            "name": "cabin_open",
            "description": "仅在用户明确要求手动接管时，打开正在运行的计算舱桌面并切到前台。自动化任务不得调用。不启动、不重启、不连接屏幕共享。",
            "inputSchema": {
                "type": "object", "required": ["name", "user_requested"],
                "properties": {"name": {"type":"string"}, "user_requested": {"type":"boolean", "const":true}}
            }
        },
        {
            "name": "cabin_stop",
            "description": "优雅停止运行中的计算舱并释放宿主机内存与复用通道。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_exec",
            "description": "通过持久化 SSH 复用通道在计算舱内执行 Shell 命令（支持 cwd 与超时保护），绝不影响宿主机。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "command"],
                "properties": {
                    "name": { "type": "string" },
                    "command": { "type": "string" },
                    "cwd": { "type": "string", "description": "可选：舱内工作目录" },
                    "timeout_secs": { "type": "integer", "description": "可选：命令超时秒数，默认 120", "default": 120 },
                    "forward_agent": { "type": "boolean", "description": "转发宿主机 SSH Agent 以拉取私有 Git 仓库", "default": false },
                    "acknowledge_proxy_change": { "type": "boolean", "description": "仅在确认宿主机代理已主动切换/关闭时设为 true，刷新当前计算舱代理基线并继续执行（无需停舱）", "default": false }
                }
            }
        },
        {
            "name": "cabin_dispatch",
            "description": "将自然语言开发/测试任务派发给舱内 Agent 执行并返回结果。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "prompt"],
                "properties": {
                    "name": { "type": "string" },
                    "prompt": { "type": "string" },
                    "workdir": { "type": "string", "description": "舱内工作目录" },
                    "agent_cmd": { "type": "string", "description": "自定义舱内执行器，默认 `pi -p`" },
                    "acknowledge_proxy_change": { "type": "boolean", "description": "仅在确认宿主机代理已主动切换/关闭时设为 true，刷新当前计算舱代理基线并继续派发", "default": false }
                }
            }
        },
        {
            "name": "cabin_screenshot",
            "description": "零打扰截取计算舱桌面实时画面，并直接返回标准 MCP 图像数据（image/jpeg base64）供多模态 Agent 视觉检查界面与排障。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_snapshot",
            "description": "为计算舱创建秒级 APFS 写时复制快照，用于高风险操作前的安全存档点。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "tag"],
                "properties": {
                    "name": { "type": "string" },
                    "tag": { "type": "string" },
                    "note": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_rollback",
            "description": "将计算舱秒级回滚到指定历史快照。",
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
            "name": "cabin_push",
            "description": "把宿主机本地文件或目录拷贝进计算舱。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "local_path", "remote_path"],
                "properties": {
                    "name": { "type": "string" },
                    "local_path": { "type": "string" },
                    "remote_path": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_pull",
            "description": "把计算舱内交付产物（如 .dmg、日志、报告）拉取到宿主机收件箱（默认 ~/.cabin/artifacts/<name>/）。",
            "inputSchema": {
                "type": "object",
                "required": ["name", "remote_path"],
                "properties": {
                    "name": { "type": "string" },
                    "remote_path": { "type": "string" },
                    "local_path": { "type": "string" }
                }
            }
        },
        {
            "name": "cabin_check",
            "description": "体检运行中计算舱的内部环境依赖（外网连通性 / VNC / Git / Node / Rust / Agent / BlackHole 声卡）。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_net_sync",
            "description": "检查舱内代理与外网连通性。仅在舱内代理端口不可达时尝试重建桥接；站点探测失败不会中断现有连接。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        },
        {
            "name": "cabin_events",
            "description": "读取近期跨 CLI / MCP / 桌面总控台的操作与通信审计日志。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "可选：按计算舱名称过滤" },
                    "limit": { "type": "integer", "default": 30 }
                }
            }
        },
        {
            "name": "cabin_delete",
            "description": "永久删除指定计算舱及其全部快照。",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": { "name": { "type": "string" } }
            }
        }
    ])
}

fn resource_definitions(manager: &CabinManager) -> Value {
    let mut list = vec![
        json!({
            "uri": "cabin://cabins",
            "name": "所有计算舱实时列表",
            "description": "返回宿主机注册的全部隔离计算舱及其运行态、IP、资源配额、磁盘占用与快照清单",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "cabin://blueprints",
            "name": "场景模板与可用系统镜像",
            "description": "返回所有内置场景模板（macos-gui-audio / macos-dev）的用途说明、默认资源配额，以及本机已就绪的系统镜像列表",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "cabin://events",
            "name": "全局操作与通信审计流",
            "description": "返回近期 MCP、CLI 与桌面总控台产生的结构化审计事件",
            "mimeType": "application/json"
        }),
    ];
    if let Ok(cabins) = manager.list() {
        for c in cabins {
            list.push(json!({
                "uri": format!("cabin://cabin/{}/status", c.name),
                "name": format!("{} 运行状态与网络详情", c.name),
                "description": format!("计算舱 {} 的实时状态、IP 与外网连通性", c.name),
                "mimeType": "application/json"
            }));
        }
    }
    Value::Array(list)
}

fn resource_templates() -> Value {
    json!([
        {
            "uriTemplate": "cabin://cabin/{name}/status",
            "name": "计算舱实时状态",
            "description": "读取指定计算舱的运行状态、网络桥接状态与快照清单",
            "mimeType": "application/json"
        },
        {
            "uriTemplate": "cabin://cabin/{name}/health",
            "name": "计算舱环境体检",
            "description": "读取指定运行中计算舱的内部工具链、声卡与外网体检结果",
            "mimeType": "application/json"
        }
    ])
}

fn handle_resource_read(manager: &CabinManager, params: &Value) -> std::result::Result<Value, String> {
    let uri = params
        .get("uri")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少必需参数 uri".to_string())?;

    let payload: Value = if uri == "cabin://cabins" {
        serde_json::to_value(manager.list().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    } else if uri == "cabin://blueprints" {
        let bases = manager
            .doctor()
            .map(|d| d.available_bases)
            .unwrap_or_default();
        json!({
            "blueprints": manager.blueprints(),
            "available_images": bases,
            "tip": "调用 cabin_create 时通常只需传入 name，blueprint 与 base_image 留空将自动选择最佳配置"
        })
    } else if uri == "cabin://events" {
        serde_json::to_value(manager.list_events(None, 50)).map_err(|e| e.to_string())?
    } else if let Some(rest) = uri.strip_prefix("cabin://cabin/") {
        if let Some(name) = rest.strip_suffix("/status") {
            let status = manager.status(name).map_err(|e| e.to_string())?;
            let network = manager.network_state(name).ok();
            json!({ "status": status, "network": network })
        } else if let Some(name) = rest.strip_suffix("/health") {
            let health = manager.probe_guest(name).map_err(|e| e.to_string())?;
            serde_json::to_value(health).map_err(|e| e.to_string())?
        } else {
            return Err(format!("未知的资源路径: {uri}"));
        }
    } else {
        return Err(format!("未知的资源 URI: {uri}"));
    };

    let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    Ok(json!({
        "contents": [{
            "uri": uri,
            "mimeType": "application/json",
            "text": text
        }]
    }))
}

fn prompt_definitions() -> Value {
    json!([
        {
            "name": "isolated-dev-workflow",
            "description": "在隔离计算舱中完成代码开发、测试并交付最终产物到宿主机收件箱的标准工作流",
            "arguments": [
                { "name": "cabin", "description": "目标计算舱名称", "required": true },
                { "name": "task", "description": "开发或修复任务描述", "required": true }
            ]
        },
        {
            "name": "gui-e2e-verify",
            "description": "使用快照存档 + GUI 端到端测试 + 视觉截屏核验的安全验收工作流",
            "arguments": [
                { "name": "cabin", "description": "目标计算舱名称", "required": true }
            ]
        }
    ])
}

fn handle_prompt_get(params: &Value) -> std::result::Result<Value, String> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少必需参数 name".to_string())?;
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    let cabin = args.get("cabin").and_then(|v| v.as_str()).unwrap_or("<cabin>");
    let task = args.get("task").and_then(|v| v.as_str()).unwrap_or("完成任务");

    let text = match name {
        "isolated-dev-workflow" => format!(
            "请完全在隔离计算舱 `{cabin}` 内完成以下任务，严禁在宿主机执行破坏性操作：\n\
            1. 调用 `cabin_start` 确保 `{cabin}` 运行就绪；\n\
            2. 调用 `cabin_snapshot` 为当前稳定状态打快照（如 `pre-task`）；\n\
            3. 使用 `cabin_exec`（必要时开启 `forward_agent: true`）在舱内完成：{task}；\n\
            4. 运行测试并如需 UI 验证可调用 `cabin_screenshot` 视觉确认；\n\
            5. 将最终构建产物（如 `.dmg` / 报告）放入 `/Volumes/My Shared Files/inbox` 或用 `cabin_pull` 交付至宿主机收件箱。"
        ),
        "gui-e2e-verify" => format!(
            "请在隔离计算舱 `{cabin}` 内执行端到端 GUI 验收：\n\
            1. 用 `cabin_check` 核验舱内声卡/外网/工具链就绪；\n\
            2. 用 `cabin_snapshot` 留存干净基线；\n\
            3. 用 `cabin_exec` 运行端到端测试套件；\n\
            4. 用 `cabin_screenshot` 截取界面画面完成视觉检查；\n\
            5. 如需复原环境，调用 `cabin_rollback` 秒级回滚。"
        ),
        other => return Err(format!("未知 Prompt: {other}")),
    };

    Ok(json!({
        "description": format!("Cabin 工作流提示词: {name}"),
        "messages": [{
            "role": "user",
            "content": { "type": "text", "text": text }
        }]
    }))
}

fn handle_tool_call(manager: &CabinManager, params: &Value) -> std::result::Result<Value, String> {
    let tool = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 tools/call 参数 name".to_string())?;
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    // MCP can initialize before Tart is installed. Only diagnostics may run without it.
    if tool != "cabin_doctor" {
        manager.tart.version().map_err(|e| e.to_string())?;
    }
    let cabin_hint = args.get("name").and_then(|v| v.as_str()).map(|s| s.to_string());
    let started = Instant::now();

    // 视觉截屏单独返回标准 MCP image 内容块
    if tool == "cabin_screenshot" {
        let name = req_str(&args, "name")?;
        let (bytes, warning) = manager.capture_thumb_bytes(&name).map_err(|e| e.to_string())?;
        let path = manager.paths.cabin_thumb(&name);
        return Ok(json!({
            "content": [
                {
                    "type": "image",
                    "mimeType": "image/jpeg",
                    "data": encode_base64(&bytes)
                },
                {
                    "type": "text",
                    "text": format!("已截取计算舱 '{name}' 当前桌面画面（{} KB，已保存至 {}）{}", bytes.len() / 1024, path.display(), warning.unwrap_or_default())
                }
            ]
        }));
    }

    let exec_res: std::result::Result<(Value, String), String> = match tool {
        "cabin_doctor" => manager
            .doctor()
            .map_err(|e| e.to_string())
            .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
            .map(|v| (v, "宿主机底座体检".into())),
        "cabin_list" => manager
            .list()
            .map_err(|e| e.to_string())
            .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
            .map(|v| (v, "读取计算舱列表".into())),
        "cabin_create" => {
            let name = req_str(&args, "name")?;
            let req = CreateCabinRequest {
                name: name.clone(),
                blueprint: args
                    .get("blueprint")
                    .and_then(|v| v.as_str())
                    .unwrap_or("macos-gui-audio")
                    .to_string(),
                base_image: args
                    .get("base_image")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                cpu: args.get("cpu").and_then(|v| v.as_u64()).map(|n| n as u32),
                memory_mb: args
                    .get("memory_mb")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as u32),
                ssh_user: None,
                ssh_key: None,
                project: args
                    .get("project")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                isolate_audio: true,
                isolate_clipboard: true,
                mounts: vec![],
            };
            manager
                .create(req)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, format!("创建计算舱 {name}")))
        }
        "cabin_start" => {
            let name = req_str(&args, "name")?;
            let auto_switch = args
                .get("auto_switch")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let wait_secs = args
                .get("wait_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(90);
            let allow_proxy_risk = args
                .get("allow_proxy_risk")
                .and_then(|v| v.as_bool())
                .unwrap_or_else(|| crate::proxy_guard::StartProxyGuardOptions::from_env().allow_risky_start);
            manager
                .start_with_guard(
                    &name,
                    auto_switch,
                    wait_secs,
                    crate::proxy_guard::StartProxyGuardOptions {
                        allow_risky_start: allow_proxy_risk,
                    },
                )
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, format!("启动计算舱 {name}")))
        }
        "cabin_open" => {
            let name = req_str(&args, "name")?;
            if args.get("user_requested").and_then(Value::as_bool) != Some(true) {
                return Err("仅在用户明确要求接管时才可打开桌面".into());
            }
            manager.focus_native(&name).map_err(|e| e.to_string())?;
            Ok((json!({"opened":"native"}), format!("接管计算舱 {name}")))
        }
        "cabin_stop" => {
            let name = req_str(&args, "name")?;
            manager
                .stop(&name)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, format!("停止计算舱 {name}")))
        }
        "cabin_exec" => {
            let name = req_str(&args, "name")?;
            let cmd = req_str(&args, "command")?;
            let cwd = args.get("cwd").and_then(|v| v.as_str());
            let timeout = args
                .get("timeout_secs")
                .and_then(|v| v.as_u64())
                .or(Some(120));
            let forward = args
                .get("forward_agent")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let ack_proxy_change = args
                .get("acknowledge_proxy_change")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            manager
                .exec_with_guard(&name, &cmd, forward, cwd, timeout, ack_proxy_change)
                .map_err(|e| e.to_string())
                .and_then(|out| {
                    let note = format!("$ {cmd} (exit={})", out.exit_code);
                    serde_json::to_value(out)
                        .map_err(|e| e.to_string())
                        .map(|v| (v, note))
                })
        }
        "cabin_dispatch" => {
            let name = req_str(&args, "name")?;
            let prompt = req_str(&args, "prompt")?;
            let workdir = args.get("workdir").and_then(|v| v.as_str());
            let agent_cmd = args.get("agent_cmd").and_then(|v| v.as_str());
            let ack_proxy_change = args
                .get("acknowledge_proxy_change")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            manager
                .dispatch_with_guard(&name, &prompt, workdir, agent_cmd, ack_proxy_change)
                .map_err(|e| e.to_string())
                .and_then(|out| {
                    let note = format!("派发任务 (exit={}): {prompt}", out.exit_code);
                    serde_json::to_value(out)
                        .map_err(|e| e.to_string())
                        .map(|v| (v, note))
                })
        }
        "cabin_snapshot" => {
            let name = req_str(&args, "name")?;
            let tag = req_str(&args, "tag")?;
            let note = args
                .get("note")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            manager
                .snapshot(&name, &tag, note)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, format!("创建快照 {tag}")))
        }
        "cabin_rollback" => {
            let name = req_str(&args, "name")?;
            let tag = req_str(&args, "tag")?;
            manager
                .rollback(&name, &tag)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, format!("回滚至快照 {tag}")))
        }
        "cabin_push" => {
            let name = req_str(&args, "name")?;
            let local = req_str(&args, "local_path")?;
            let remote = req_str(&args, "remote_path")?;
            manager
                .push(&name, Path::new(&local), &remote)
                .map_err(|e| e.to_string())?;
            Ok((
                json!({ "pushed": local, "remote": remote }),
                format!("推送文件 -> {remote}"),
            ))
        }
        "cabin_pull" => {
            let name = req_str(&args, "name")?;
            let remote = req_str(&args, "remote_path")?;
            let local = args.get("local_path").and_then(|v| v.as_str());
            let dest = manager
                .pull(&name, &remote, local.map(Path::new))
                .map_err(|e| e.to_string())?;
            Ok((
                json!({ "pulled": remote, "local": dest }),
                format!("拉取产物 <- {remote}"),
            ))
        }
        "cabin_check" => {
            let name = req_str(&args, "name")?;
            manager
                .probe_guest(&name)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
                .map(|v| (v, "执行舱内环境体检".into()))
        }
        "cabin_net_sync" => {
            let name = req_str(&args, "name")?;
            manager
                .ensure_network(&name)
                .map_err(|e| e.to_string())
                .and_then(|v| {
                    let s = v.summary.clone();
                    serde_json::to_value(v)
                        .map_err(|e| e.to_string())
                        .map(|val| (val, s))
                })
        }
        "cabin_events" => {
            let name = args.get("name").and_then(|v| v.as_str());
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(30) as usize;
            let list = manager.list_events(name, limit);
            serde_json::to_value(list)
                .map_err(|e| e.to_string())
                .map(|v| (v, "读取审计事件".into()))
        }
        "cabin_delete" => {
            let name = req_str(&args, "name")?;
            manager.delete(&name).map_err(|e| e.to_string())?;
            Ok((json!({ "deleted": name }), format!("删除计算舱 {name}")))
        }
        other => Err(format!("未知工具: {other}")),
    };

    let ms = started.elapsed().as_millis() as u64;
    match exec_res {
        Ok((payload, summary)) => {
            if tool != "cabin_events" {
                manager.record_activity("mcp", tool, cabin_hint.as_deref(), true, ms, summary);
            }
            let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
            Ok(json!({
                "content": [{ "type": "text", "text": text }]
            }))
        }
        Err(err) => {
            manager.record_activity("mcp", tool, cabin_hint.as_deref(), false, ms, &err);
            Err(err)
        }
    }
}

fn req_str(args: &Value, key: &str) -> std::result::Result<String, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .ok_or_else(|| format!("缺少必需参数: {key}"))
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_definitions_are_valid_and_complete() {
        let defs = tool_definitions();
        let arr = defs.as_array().expect("tools array");
        assert!(arr.len() >= 17);
        assert!(arr.iter().any(|t| t["name"] == "cabin_screenshot"));
        assert!(arr.iter().any(|t| t["name"] == "cabin_events"));
        for item in arr {
            assert!(item.get("name").and_then(|v| v.as_str()).is_some());
            assert!(item.get("description").and_then(|v| v.as_str()).is_some());
            assert!(item.get("inputSchema").is_some());
        }
    }

    #[test]
    fn base64_encodes_standard_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"Cabin"), "Q2FiaW4=");
    }
}
