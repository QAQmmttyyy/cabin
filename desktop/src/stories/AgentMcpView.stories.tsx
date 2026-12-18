import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { AgentMcpView, type AgentMcpViewProps } from "../components/AgentMcpView";
import { Sidebar } from "../components/Sidebar";
import {
  MOCK_CABIN_RUNNING,
  MOCK_MCP_CLIENTS,
  MOCK_MCP_PROBE_ERR,
  MOCK_MCP_PROBE_OK,
  MOCK_SKILL_TARGETS,
} from "./fixtures";

const success = `MCP 通信正常（${MOCK_MCP_PROBE_OK.protocol_version} · ${MOCK_MCP_PROBE_OK.tool_count} 工具 · ${MOCK_MCP_PROBE_OK.latency_ms}ms）`;

function McpFrame(props: AgentMcpViewProps) {
  const [clients, setClients] = useState(props.clients);
  const [skills, setSkills] = useState(props.skillTargets);
  const [probe, setProbe] = useState(props.probe);
  const [banner, setBanner] = useState(props.banner);

  return (
    <div className="app-shell">
      <Sidebar
        cabins={[MOCK_CABIN_RUNNING]}
        nav={{ kind: "mcp" }}
        busy={false}
        configuredClientsCount={clients.filter((c) => c.configured).length}
        envOkCount={9}
        envTotal={9}
        activeCount={1}
        maxActive={1}
        hostMemoryGb={16}
        diskFreeGb={145}
        onSelectNav={() => {}}
        onRefresh={() => {}}
        onOpenCreate={() => {}}
      />
      <main className="main">
        <AgentMcpView
          {...props}
          clients={clients}
          skillTargets={skills}
          probe={probe}
          banner={banner}
          onDismissBanner={() => setBanner(null)}
          onTestMcp={() => {
            setProbe(MOCK_MCP_PROBE_OK);
            setBanner({
              kind: "ok",
              text: success,
            });
          }}
          onToggleClient={(target) => {
            setClients((prev) =>
              prev.map((c) =>
                c.id === target.id ? { ...c, configured: !c.configured } : c
              )
            );
            setBanner({
              kind: "ok",
              text: target.configured
                ? `已从 ${target.name} 移除 Cabin MCP 配置`
                : `已为 ${target.name} 写入 Cabin MCP 配置`,
            });
          }}
          onInstallSkill={(targetId) => {
            setSkills((prev) =>
              prev.map((s) =>
                targetId === "all" || s.id === targetId
                  ? { ...s, installed: true, up_to_date: true }
                  : s
              )
            );
            setBanner({ kind: "ok", text: "已安装最新 Cabin Skill" });
          }}
          onCopyText={(_text, label) => setBanner({ kind: "ok", text: label })}
          onCopySkillMarkdown={() =>
            setBanner({ kind: "ok", text: "已复制完整 SKILL.md 原文" })
          }
        />
      </main>
    </div>
  );
}

const meta: Meta<typeof McpFrame> = {
  title: "生态接入/AgentMcpView",
  component: McpFrame,
  args: {
    cabinBin: "/Users/demo/.local/bin/cabin",
    delivery: {
      desktop: "0.2.1", installed: {version: "0.2.1", hash: "same"}, previous: {version: "0.2.0", hash: "old"},
      bundled: {version: "0.2.1", hash: "same"}, stale: 1, blocked: false, usable: true, entry: "/Users/demo/.local/bin/cabin",
    },
    onCheckCli: () => {}, onChangeCli: () => {},
    clients: MOCK_MCP_CLIENTS,
    skillTargets: MOCK_SKILL_TARGETS,
    probe: null,
    busyKey: null,
    banner: null,
    onDismissBanner: () => {},
    onTestMcp: () => {},
    onToggleClient: () => {},
    onInstallSkill: () => {},
    onCopyText: () => {},
    onCopySkillMarkdown: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof McpFrame>;

export const 默认态_MCP与Skill与Prompt一键复制: Story = {};

export const 首次安装命令行: Story = {
  args: { delivery: { desktop: "0.2.1", installed: null, previous: null, bundled: {version: "0.2.1", hash: "same"}, stale: null, blocked: false, usable: false, entry: "cabin" }, cabinBin: "cabin" },
};

export const 握手已通过_生产态: Story = {
  args: {
    probe: MOCK_MCP_PROBE_OK,
    banner: { kind: "ok", text: success },
  },
};

export const 握手异常报错态: Story = {
  args: {
    probe: MOCK_MCP_PROBE_ERR,
    banner: {
      kind: "err",
      text: "无法启动 MCP 进程：未找到可执行文件 ~/.local/bin/cabin",
    },
  },
};
