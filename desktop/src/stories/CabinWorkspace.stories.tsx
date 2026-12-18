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
  const [cwd, setCwd] = useState(props.termCwd);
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
          termCwd={cwd}
          termEntries={entries}
          onTabChange={setTab}
          onDismissBanner={() => setBanner(null)}
          onHealNetwork={() => {
            setNet(MOCK_NET_ONLINE);
            setBanner({ kind: "ok", text: "外网已重新连接（代理 :7890）" });
          }}
          onExecCommand={(cmd) => {
            const nextCwd = cmd.startsWith("cd ") ? cmd.slice(3).trim() || "~" : cwd;
            setCwd(nextCwd);
            setEntries((prev) => [
              ...prev,
              {
                id: Date.now(),
                cwd,
                command: cmd,
                output: {
                  exit_code: 0,
                  cwd: nextCwd,
                  duration_ms: 41,
                  stdout: `[模拟输出] 在 ${nextCwd} 执行完成: ${cmd}`,
                  stderr: "",
                },
              },
            ]);
          }}
          onClearTerminal={() => setEntries([])}
          onCopyPassword={() => setBanner({ kind: "ok", text: "已复制屏幕共享密码" })}
          onCopyText={(_t, label) => setBanner({ kind: "ok", text: label })}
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
  inbox: [
    {name:'验收报告.pdf', size:1147632, modified:1750000000},
    {name:'测试截图及录屏', size:null, modified:1749000000},
    {name:'build-1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef-macos.dmg', size:5702016, modified:1748000000},
  ],
  termCwd: "~/projects/chatfly",
  termEntries: MOCK_TERM_ENTRIES,
  onTabChange: noop,
  onDismissBanner: noop,
  onStart: noop,
  onSaveMode: noop,
  onRestart: noop,
  onFocusNative: noop,
  onStop: noop,
  onToggleLiveTile: noop,
  onCaptureThumb: noop,
  onOpenSystemScreenSharing: noop,
  onOpenSshTerminal: noop,
  onOpenArtifacts: noop,
  onDelete: noop,
  onHealNetwork: noop,
  onRefreshEvents: noop,
  onCreateSnapshot: noop,
  onRollbackSnapshot: noop,
  onProbeHealth: noop,
  onExecCommand: noop,
  onClearTerminal: noop,
  onVerifyLogin: async () => "admin",
  onReadPublicKey: async () => "ssh-ed25519 example",
  onReadPassword: async () => "example",
  onCopyPassword: noop,
};

const meta: Meta<typeof ShellFrame> = {
  title: "工作台/CabinWorkspace",
  component: ShellFrame,
  args: baseArgs,
};

export default meta;
type Story = StoryObj<typeof ShellFrame>;

export const 运行中_外网正常含磁盘容量: Story = {};

export const 随时接管_关窗不停机: Story = {
  args: {
    cabin: { ...MOCK_CABIN_RUNNING, window_runtime: true, detachable: true,
      running_mode: { native: false, isolate_audio: true, isolate_clipboard: true } },
    thumbUrl: undefined,
    pinHudForPreview: true,
  },
};

export const 原生窗口_共享音频: Story = {
  args: {
    cabin: { ...MOCK_CABIN_RUNNING, running_mode: { native: true, isolate_audio: false, isolate_clipboard: true } },
    thumbUrl: undefined,
  },
};

export const 运行中_外网断开降级_带重连条与按钮: Story = {
  args: {
    networkState: MOCK_NET_DEGRADED,
  },
};

export const 主机身份未确认_只允许重检: Story = {
  args: {
    networkState: { ...MOCK_NET_DEGRADED, mode: 'identity', online: false, summary: '无法确认 SSH 主机身份' },
    thumbUrl: undefined,
  },
};

export const 运行中_顶部带通知条_验证完整滚动不裁切: Story = {
  args: {
    banner: {
      kind: "ok",
      text: "已拉起 macOS 系统屏幕共享（账号 admin），如需输入密码可点右侧复制",
      actionLabel: "复制密码",
      onAction: noop,
    },
    lastSyncNotice: "MCP 刚刚同步 · cabin_exec",
    networkState: MOCK_NET_DEGRADED,
  },
};

export const 运行中_未手动截图: Story = {
  args: { thumbUrl: undefined },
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

export const 运行中_深色Shell终端_路径与暗色滚动条: Story = {
  args: {
    tab: "terminal",
  },
};

export const 运行中_终端初始态与快捷命令: Story = {
  args: {
    tab: "terminal",
    termCwd: "~",
    termEntries: [],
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
