import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import {
  CabinWorkspace,
  type CabinWorkspaceProps,
  type InspectorTab,
} from "../components/CabinWorkspace";
import { Sidebar } from "../components/Sidebar";
import {
  MOCK_CABIN_RUNNING,
  MOCK_CABIN_STOPPED,
  MOCK_DESKTOP_SVG,
  MOCK_EVENTS,
  MOCK_GUEST_HEALTH,
  MOCK_NET_DEGRADED,
  MOCK_NET_ONLINE,
  MOCK_TERM_ENTRIES,
} from "./fixtures";

function ShellFrame(props: CabinWorkspaceProps) {
  const [tab, setTab] = useState<InspectorTab>(props.tab);
  const [banner, setBanner] = useState(props.banner);
  const [net, setNet] = useState(props.networkState);
  const [entries, setEntries] = useState(props.termEntries);

  return (
    <div className="app-shell">
      <Sidebar
        cabins={[MOCK_CABIN_RUNNING, MOCK_CABIN_STOPPED]}
        nav={{ kind: "cabin", name: props.cabin.name }}
        busy={false}
        configuredClientsCount={1}
        envOkCount={8}
        envTotal={8}
        activeCount={props.activeCount}
        maxActive={props.maxActive}
        hostMemoryGb={16}
        diskFreeGb={145}
        onSelectNav={() => {}}
        onRefresh={() => {}}
        onOpenCreate={() => {}}
      />
      <main className="main">
        <CabinWorkspace
          {...props}
          tab={tab}
          banner={banner}
          networkState={net}
          termEntries={entries}
          onTabChange={setTab}
          onDismissBanner={() => setBanner(null)}
          onHealNetwork={() => {
            setNet(MOCK_NET_ONLINE);
            setBanner({ kind: "ok", text: "外网已重新连接（代理 :7890）" });
          }}
          onExecCommand={(cmd) =>
            setEntries((prev) => [
              ...prev,
              {
                id: Date.now(),
                command: cmd,
                output: { exit_code: 0, stdout: `[模拟输出] 已在舱内执行: ${cmd}`, stderr: "" },
              },
            ])
          }
          onClearTerminal={() => setEntries([])}
        />
      </main>
    </div>
  );
}

const noop = () => {};

const baseArgs: CabinWorkspaceProps = {
  cabin: MOCK_CABIN_RUNNING,
  tab: "overview",
  busyKey: null,
  banner: null,
  activeCount: 1,
  maxActive: 1,
  runningOtherName: null,
  thumbUrl: MOCK_DESKTOP_SVG,
  networkState: MOCK_NET_ONLINE,
  guestHealth: MOCK_GUEST_HEALTH,
  events: MOCK_EVENTS,
  termEntries: MOCK_TERM_ENTRIES,
  onTabChange: noop,
  onDismissBanner: noop,
  onStart: noop,
  onStop: noop,
  onOpenTakeover: noop,
  onToggleLiveTile: noop,
  onCaptureThumb: noop,
  onOpenSystemScreenSharing: noop,
  onOpenArtifacts: noop,
  onDelete: noop,
  onHealNetwork: noop,
  onRefreshEvents: noop,
  onCreateSnapshot: noop,
  onRollbackSnapshot: noop,
  onProbeHealth: noop,
  onExecCommand: noop,
  onClearTerminal: noop,
};

const meta: Meta<typeof ShellFrame> = {
  title: "工作台/CabinWorkspace",
  component: ShellFrame,
  args: baseArgs,
};

export default meta;
type Story = StoryObj<typeof ShellFrame>;

export const 运行中_外网正常: Story = {};

export const 运行中_外网断开降级_带重连条与按钮: Story = {
  args: {
    networkState: MOCK_NET_DEGRADED,
  },
};

export const 运行中_顶部带通知条_验证完整滚动不裁切: Story = {
  args: {
    banner: { kind: "ok", text: "MCP 通信正常（2025-03-26 · 16 工具 · 68ms）" },
    networkState: MOCK_NET_DEGRADED,
  },
};

export const 运行中_视口悬浮HUD常显态: Story = {
  args: {
    pinHudForPreview: true,
  },
};

export const 运行中_活动日志审计流: Story = {
  args: {
    tab: "activity",
  },
};

export const 运行中_快照列表与回滚: Story = {
  args: {
    tab: "snapshots",
  },
};

export const 运行中_舱内环境体检: Story = {
  args: {
    tab: "health",
  },
};

export const 运行中_一体化深色终端控制台: Story = {
  args: {
    tab: "terminal",
  },
};

export const 已停止_配额空闲可直接启动: Story = {
  args: {
    cabin: MOCK_CABIN_STOPPED,
    activeCount: 0,
    maxActive: 1,
    thumbUrl: undefined,
    networkState: undefined,
  },
};

export const 已停止_配额已满提示切换启动: Story = {
  args: {
    cabin: MOCK_CABIN_STOPPED,
    activeCount: 1,
    maxActive: 1,
    runningOtherName: "chatfly-dev",
    thumbUrl: undefined,
    networkState: undefined,
  },
};
