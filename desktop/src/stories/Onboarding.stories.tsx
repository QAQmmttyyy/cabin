import type { Meta, StoryObj } from "@storybook/react";
import { OnboardingView, type OnboardingViewProps } from "../components/OnboardingView";
import { Sidebar } from "../components/Sidebar";
import { MOCK_DOCTOR_DEGRADED, MOCK_DOCTOR_OK } from "./fixtures";
import { firstRunStep } from "../utils";

function OnboardingFrame(props: OnboardingViewProps) {
  const okCount = props.doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const total = props.doctor?.checks.length ?? 0;
  return (
    <div className="app-shell">
      <Sidebar
        cabins={[]}
        canCreate={firstRunStep(props.doctor) === "ready"}
        inventoryAvailable={props.doctor?.inventory_available}
        nav={{ kind: "cabin", name: "" }}
        busy={false}
        configuredClientsCount={props.configuredClientsCount}
        envOkCount={okCount}
        envTotal={total}
        activeCount={0}
        maxActive={1}
        hostMemoryGb={props.doctor?.host_memory_gb}
        diskFreeGb={props.doctor?.disk_free_gb}
        onSelectNav={() => {}}
        onRefresh={() => {}}
        onOpenCreate={() => {}}
      />
      <main className="main">
        <OnboardingView {...props} />
      </main>
    </div>
  );
}

const meta: Meta<typeof OnboardingFrame> = {
  title: "首次使用/OnboardingView",
  component: OnboardingFrame,
  args: {
    doctor: MOCK_DOCTOR_DEGRADED,
    configuredClientsCount: 0,
    skillInstalledCount: 0,
    onBootstrap: () => {},
    onPrepare: () => {},
    onOpenCreate: () => {},
    onOpenMcp: () => {},
    onOpenEnv: () => {},
    onCopy: () => {},
    onRefresh: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof OnboardingFrame>;

export const 首次安装_环境待初始化: Story = {};

export const 缺少运行环境_仅已安装指南: Story = {
  args: {
    skillInstalledCount: 1,
    doctor: {
      ...MOCK_DOCTOR_DEGRADED,
      inventory_available: false, registered_cabins: 0, tart_version: "", running_vms: [],
      checks: [{ id: "tart", label: "运行环境", status: "error", detail: "未找到可用的 Tart", hint: "brew install cirruslabs/cli/tart" }],
    },
  },
};

export const 待下载镜像: Story = {
  args: { doctor: { ...MOCK_DOCTOR_OK, registered_cabins: 0, available_bases: [], running_vms: [],
    checks: [...MOCK_DOCTOR_OK.checks.filter(c => c.id !== "base_images"),
      { id: "base_images", label: "本地系统镜像", status: "error", detail: "尚未准备 macOS 系统镜像", hint: "tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest" }],
  } },
};

export const 环境与Agent已就绪_等待创建首舱: Story = {
  args: {
    doctor: MOCK_DOCTOR_OK,
    configuredClientsCount: 2,
    skillInstalledCount: 2,
  },
};
