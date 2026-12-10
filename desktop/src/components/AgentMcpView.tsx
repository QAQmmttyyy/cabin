import { IconActivity, IconCheck, IconCopy } from "../Icons";
import type { McpClientStatus, McpProbeResult } from "../types";

export interface AgentMcpViewProps {
  cabinBin: string;
  clients: McpClientStatus[];
  probe: McpProbeResult | null;
  busyKey: string | null;
  banner: { kind: "ok" | "err"; text: string } | null;
  onDismissBanner: () => void;
  onTestMcp: () => void;
  onToggleClient: (client: McpClientStatus) => void;
  onCopyJson: (json: string) => void;
}

export function AgentMcpView({
  cabinBin,
  clients,
  probe,
  busyKey,
  banner,
  onDismissBanner,
  onTestMcp,
  onToggleClient,
  onCopyJson,
}: AgentMcpViewProps) {
  const genericMcpSnippet = JSON.stringify(
    { mcpServers: { cabin: { command: cabinBin, args: ["mcp"] } } },
    null,
    2
  );

  return (
    <>
      <header className="topbar">
        <div className="topbar-title-wrap">
          <h1 className="topbar-title">Agent 与 MCP 接入</h1>
          <div className="topbar-sub">
            通过标准 MCP 协议向任意 AI Agent 开放隔离计算舱（命令执行 · 快照回滚 · 桌面视觉截屏 · 资源订阅）
          </div>
        </div>
        <div className="topbar-actions">
          <button
            className="btn btn-primary"
            disabled={busyKey !== null}
            onClick={onTestMcp}
          >
            <IconActivity size={13} />
            {busyKey === "mcp:probe" ? "验证中…" : "验证 MCP 通信"}
          </button>
        </div>
      </header>

      {banner && (
        <div className={`toast ${banner.kind === "err" ? "err" : ""}`}>
          <span>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={onDismissBanner}>
            关闭
          </button>
        </div>
      )}

      <div className="main-body">
        <div className="main-body-inner">
          <div>
            <div className="section-heading">
              <h3>MCP 服务运行状态</h3>
              <span className="mono">{cabinBin} mcp</span>
            </div>
            <div className="group-card">
              <div className="group-row">
                <span className="group-row-label">通信传输方式</span>
                <span className="group-row-value mono">JSON-RPC 2.0 over stdio</span>
              </div>
              <div className="group-row">
                <span className="group-row-label">开放能力</span>
                <span className="group-row-value">
                  {probe
                    ? `${probe.tool_count} 项工具 · ${probe.resource_count} 项资源 · ${probe.prompt_count} 套工作流模板`
                    : "16 项工具（含视觉截屏）· 实时状态资源 · 工作流模板"}
                </span>
              </div>
              <div className="group-row">
                <span className="group-row-label">端到端握手验证</span>
                <span className="group-row-value">
                  {probe ? (
                    <span className={`status-label ${probe.ok ? "ok" : "err"}`}>
                      <span className={`dot ${probe.ok ? "ok" : "err"}`} />
                      {probe.ok
                        ? `已通过 · 协议 ${probe.protocol_version} · ${probe.latency_ms} ms`
                        : probe.error ?? "握手失败"}
                    </span>
                  ) : (
                    <span style={{ color: "var(--ink-tertiary)" }}>
                      点击右上角「验证 MCP 通信」执行真实协议握手
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          <div>
            <div className="section-heading">
              <h3>本机 AI 工具一键接入</h3>
              <span>自动保留原有配置，原子安全写入</span>
            </div>
            <div className="group-card">
              {clients.map((client) => (
                <div key={client.id} className="group-row">
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontWeight: 560,
                      }}
                    >
                      <span>{client.name}</span>
                      <span className="caller-tag">{client.category}</span>
                      {!client.installed && (
                        <span
                          style={{
                            fontSize: 11,
                            color: "var(--ink-tertiary)",
                            fontWeight: 400,
                          }}
                        >
                          未检测到安装
                        </span>
                      )}
                    </div>
                    <div className="group-row-sub mono">{client.config_path}</div>
                  </div>
                  <div className="group-row-value">
                    {client.configured && (
                      <span className="status-label ok">
                        <IconCheck size={13} /> 已接入
                      </span>
                    )}
                    <button
                      className={`btn btn-sm ${
                        client.installed && !client.configured ? "btn-primary" : ""
                      }`}
                      disabled={busyKey !== null}
                      onClick={() => onToggleClient(client)}
                    >
                      {busyKey === `mcp:${client.id}`
                        ? "写入中…"
                        : client.configured
                          ? "移除配置"
                          : "一键接入"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="section-heading">
              <h3>其他 MCP 客户端通用配置</h3>
              <button
                className="btn btn-sm"
                onClick={() => onCopyJson(genericMcpSnippet)}
              >
                <IconCopy size={12} /> 复制 JSON
              </button>
            </div>
            <pre className="code-block">{genericMcpSnippet}</pre>
          </div>
        </div>
      </div>
    </>
  );
}
