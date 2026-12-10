import { useState } from "react";
import { IconCheckCircle, IconCopy, IconPlay, IconSparkles } from "../Icons";
import type { McpClientStatus, McpProbeResult, SkillTargetStatus } from "../types";
import { buildAgentSetupPrompt, buildSkillSetupPrompt } from "../utils";

export interface AgentMcpViewProps {
  cabinBin: string;
  clients: McpClientStatus[];
  skillTargets: SkillTargetStatus[];
  probe: McpProbeResult | null;
  busyKey: string | null;
  banner: { kind: "ok" | "err"; text: string } | null;
  onDismissBanner: () => void;
  onTestMcp: () => void;
  onToggleClient: (client: McpClientStatus) => void;
  onInstallSkill: (targetId: string) => void;
  onCopyText: (text: string, label: string) => void;
  onCopySkillMarkdown: () => void;
}

export function AgentMcpView({
  cabinBin,
  clients,
  skillTargets,
  probe,
  busyKey,
  banner,
  onDismissBanner,
  onTestMcp,
  onToggleClient,
  onInstallSkill,
  onCopyText,
  onCopySkillMarkdown,
}: AgentMcpViewProps) {
  const [configTab, setConfigTab] = useState<"prompt" | "json">("prompt");

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        cabin: {
          command: cabinBin,
          args: ["mcp"],
        },
      },
    },
    null,
    2
  );
  const agentSetupPrompt = buildAgentSetupPrompt(cabinBin);
  const skillSetupPrompt = buildSkillSetupPrompt(cabinBin);

  const installedSkillCount = skillTargets.filter((s) => s.installed).length;
  const allSkillsUpToDate =
    skillTargets.length > 0 && skillTargets.every((s) => s.installed && s.up_to_date);

  return (
    <>
      <header className="topbar" data-tauri-drag-region>
        <div className="topbar-left">
          <div className="topbar-title-row">
            <h1 className="topbar-title">Agent、MCP 与 Skill 接入</h1>
          </div>
          <div className="topbar-meta">
            <span>本地 stdio MCP Server（本机直连、无需联网下载）</span>
            <span>·</span>
            <span>标准工具、视觉截屏、资源订阅与 Agent Skill</span>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busyKey === "mcp-test"}
            onClick={onTestMcp}
          >
            <IconPlay size={12} />
            {busyKey === "mcp-test" ? "验证中…" : "测试 MCP 通信"}
          </button>
        </div>
      </header>

      {banner && (
        <div className="toast-wrap">
          <div className={`toast ${banner.kind}`}>
            <span>{banner.text}</span>
            <button
              type="button"
              className="btn-icon"
              style={{ width: 22, height: 22 }}
              onClick={onDismissBanner}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div className="main-body">
        <div className="main-body-inner">
          {/* 1. 本地 MCP Server 实测状态 */}
          <div className="group-card">
            <div className="group-row">
              <span className="group-row-label">
                本地 MCP 进程入口
                <span className="group-row-hint">
                  运行在本机的 stdio 服务（并非云端商店插件，因此无需在市场搜索）
                </span>
              </span>
              <span className="group-row-value mono">{cabinBin} mcp</span>
            </div>
            <div className="group-row">
              <span className="group-row-label">端到端握手状态</span>
              <span className="group-row-value">
                {probe ? (
                  probe.ok ? (
                    <span className="status-tag ok">
                      <span className="dot running" />
                      {probe.protocol_version} · {probe.tool_count} 工具 · {probe.resource_count}{" "}
                      资源 · {probe.prompt_count} 工作流 · {probe.latency_ms}ms
                    </span>
                  ) : (
                    <span className="status-tag err">
                      <span className="dot error" />
                      {probe.error || "握手失败"}
                    </span>
                  )
                ) : (
                  <span style={{ color: "var(--text-tertiary)" }}>
                    点击右上角「测试 MCP 通信」执行真实 stdio 握手
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* 2. 一键写入已检测客户端 */}
          <div>
            <div className="section-head">
              <span className="section-title">本机 AI 客户端一键接入</span>
              <span className="section-note">自动写入对应配置文件，安全保留原有其他 MCP 配置</span>
            </div>
            <div className="group-card">
              {clients.map((c) => (
                <div className="client-row" key={c.id}>
                  <div className="client-info">
                    <div className="client-name-line">
                      <span className="client-name">{c.name}</span>
                      <span className="client-cat">{c.category}</span>
                      {!c.installed && <span className="client-cat">未检测到安装</span>}
                      {c.configured && (
                        <span className="status-tag ok" style={{ fontSize: 11.5 }}>
                          <IconCheckCircle size={12} />
                          已接入
                        </span>
                      )}
                    </div>
                    <div className="client-desc">{c.detail}</div>
                    <div className="client-path">{c.config_path}</div>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm ${c.configured ? "" : "btn-primary"}`}
                    disabled={busyKey === `mcp-cfg-${c.id}`}
                    onClick={() => onToggleClient(c)}
                  >
                    {busyKey === `mcp-cfg-${c.id}`
                      ? "写入中…"
                      : c.configured
                        ? "移除配置"
                        : "一键接入"}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 3. 复制 Prompt 给任意 Agent 自动配置 / 复制 JSON 配置 */}
          <div>
            <div className="section-head">
              <span className="section-title">接入其他任意 AI Agent</span>
              <span className="section-note">
                直接把引导 Prompt 发给你的 Agent 让它自己配好，或复制标准 JSON 手动粘贴
              </span>
            </div>
            <div className="group-card">
              <div className="prompt-card-head">
                <div className="segmented-mini" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={configTab === "prompt"}
                    className={`seg-mini-btn ${configTab === "prompt" ? "active" : ""}`}
                    onClick={() => setConfigTab("prompt")}
                  >
                    <IconSparkles size={12} />
                    交给 Agent 自动配置（推荐）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={configTab === "json"}
                    className={`seg-mini-btn ${configTab === "json" ? "active" : ""}`}
                    onClick={() => setConfigTab("json")}
                  >
                    标准 MCP JSON 配置
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() =>
                    configTab === "prompt"
                      ? onCopyText(agentSetupPrompt, "已复制 Agent 自动接入 Prompt，直接粘贴发给你的 Agent 即可")
                      : onCopyText(mcpSnippet, "已复制标准 MCP JSON 配置")
                  }
                >
                  <IconCopy size={12} />
                  {configTab === "prompt" ? "复制接入 Prompt" : "复制 JSON 配置"}
                </button>
              </div>
              <pre className="code-block code-block-flush">
                {configTab === "prompt" ? agentSetupPrompt : mcpSnippet}
              </pre>
            </div>
          </div>

          {/* 4. Cabin Agent Skill 分发与一键安装 */}
          <div>
            <div className="section-head">
              <span className="section-title">Agent Skill（操作规范与最佳实践）</span>
              <span className="section-note">
                {installedSkillCount}/{skillTargets.length} 处已安装 · 让 Agent 懂得配额保护、快照回滚与收件箱协作
              </span>
            </div>
            <div className="group-card">
              <div className="prompt-card-head">
                <div className="skill-summary-text">
                  让任意支持 Agent Skills 规范的 Agent 自动识别何时调用 Cabin
                </div>
                <div className="skill-actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onCopyText(
                        skillSetupPrompt,
                        "已复制 Skill 安装 Prompt，发给任意 Agent 即可自动安装学习"
                      )
                    }
                  >
                    <IconCopy size={12} />
                    复制安装 Prompt
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onCopySkillMarkdown}
                  >
                    <IconCopy size={12} />
                    复制 SKILL.md
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${allSkillsUpToDate ? "" : "btn-primary"}`}
                    disabled={busyKey === "skill-all"}
                    onClick={() => onInstallSkill("all")}
                  >
                    {busyKey === "skill-all"
                      ? "安装中…"
                      : allSkillsUpToDate
                        ? "重新同步全部"
                        : "一键安装到全部目录"}
                  </button>
                </div>
              </div>

              {skillTargets.map((s) => (
                <div className="client-row" key={s.id}>
                  <div className="client-info">
                    <div className="client-name-line">
                      <span className="client-name">{s.name}</span>
                      {s.installed && s.up_to_date ? (
                        <span className="status-tag ok" style={{ fontSize: 11.5 }}>
                          <IconCheckCircle size={12} />
                          已安装最新
                        </span>
                      ) : s.installed ? (
                        <span className="status-tag warn" style={{ fontSize: 11.5 }}>
                          有新版可更新
                        </span>
                      ) : (
                        <span className="client-cat">未安装</span>
                      )}
                    </div>
                    <div className="client-desc">{s.detail}</div>
                    <div className="client-path">{s.path}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyKey === `skill-${s.id}`}
                    onClick={() => onInstallSkill(s.id)}
                  >
                    {busyKey === `skill-${s.id}`
                      ? "写入中…"
                      : s.installed && s.up_to_date
                        ? "重新写入"
                        : s.installed
                          ? "更新"
                          : "安装"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
