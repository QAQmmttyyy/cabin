import type { Meta, StoryObj } from "@storybook/react";
import { ConfirmSheet, type ConfirmDialogState } from "../components/ConfirmSheet";
import { CreateCabinModal } from "../components/CreateCabinModal";
import { buildProxyStartConfirm } from "../utils";
import { MOCK_BLUEPRINTS } from "./fixtures";

const meta: Meta = {
  title: "弹窗与安全护栏/Dialogs",
};

export default meta;

export const 新建计算舱_极简场景卡片: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#f6f6f7" }}>
      <CreateCabinModal
        open
        blueprints={MOCK_BLUEPRINTS}
        availableBases={[
          "chatfly-e2e-gold",
          "flyagent-gold",
          "ghcr.io/cirruslabs/macos-sequoia-base:latest",
        ]}
        existingNames={["chatfly-dev"]}
        onClose={() => {}}
        onSubmit={() => {}}
      />
    </div>
  ),
};

export const 新建计算舱_展开高级设置与自研下拉框: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#f6f6f7" }}>
      <CreateCabinModal
        open
        initialName="chatfly-dev"
        initialAdvancedOpen
        blueprints={MOCK_BLUEPRINTS}
        availableBases={[
          "chatfly-e2e-gold",
          "ghcr.io/cirruslabs/macos-sequoia-base@sha256:8386ef670c04b38e57bd0e97fe2cde6bc0598e1bcfba0212ecba1814e659a6b1",
        ]}
        existingNames={["chatfly-dev"]}
        onClose={() => {}}
        onSubmit={() => {}}
      />
    </div>
  ),
};

export const 新建计算舱_无系统镜像引导态: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#f6f6f7" }}>
      <CreateCabinModal
        open
        blueprints={MOCK_BLUEPRINTS}
        availableBases={[]}
        existingNames={[]}
        onClose={() => {}}
        onSubmit={() => {}}
      />
    </div>
  ),
};

const confirmDelete: ConfirmDialogState = {
  title: '删除计算舱 "chatfly-dev"',
  description: "此操作不可撤销，请确认重要产物已移入收件箱。",
  detail: "将同时永久删除 2 个关联快照（宿主机收件箱目录不会被删除）。",
  confirmLabel: "永久删除",
  danger: true,
  onConfirm: () => {},
};

export const 高危确认_删除计算舱: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#f6f6f7" }}>
      <ConfirmSheet dialog={confirmDelete} onClose={() => {}} />
    </div>
  ),
};

const confirmSwitch: ConfirmDialogState = {
  title: '切换到计算舱 "flyagent-dev"',
  description: "当前宿主机活跃配额已满（1/1），需要先停止正在运行的计算舱。",
  detail: '将优雅停止 "chatfly-dev"（保留其全部文件与快照），然后静默启动 "flyagent-dev"。',
  confirmLabel: "停止旧舱并启动",
  onConfirm: () => {},
};

export const 配额满切换确认弹窗: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#f6f6f7" }}>
      <ConfirmSheet dialog={confirmSwitch} onClose={() => {}} />
    </div>
  ),
};

const confirmProxyRisk: ConfirmDialogState = {
  ...buildProxyStartConfirm("chatfly-dev", {
    risk: "high",
    blocked: true,
    snapshot: {
      proxy: { host: "127.0.0.1", port: 7890 },
      system_proxy: { host: "127.0.0.1", port: 7890 },
      env_proxy: { host: "127.0.0.1", port: 7890 },
      system_proxy_enabled: true,
      is_loopback: true,
      reachable: false,
      detected_clients: ["FlClash", "FlClashCore"],
    },
    reason: "",
  }),
  onConfirm: () => {},
};

export const 代理风险确认_一键放行启动: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "linear-gradient(90deg,#f6f6f7 23%,#000 23%)" }}>
      <ConfirmSheet dialog={confirmProxyRisk} onClose={() => {}} />
    </div>
  ),
};

export const 回滚确认_长快照名称: StoryObj = {
  render: () => (
    <div style={{ height: "100vh", background: "#000" }}>
      <ConfirmSheet dialog={{
        title: `回滚到快照「${"before-".repeat(6)}update」`,
        description: "当前磁盘内容将被快照替换。请先备份要保留的文件。",
        detail: "请先导出要保留的文件。回滚会中断任务，快照后的磁盘改动将丢失。快照本身保留，计算舱保持停止。",
        confirmLabel: "确认回滚",
        danger: true,
        onConfirm: () => {},
      }} onClose={() => {}} />
    </div>
  ),
};
