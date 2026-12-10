import type { Meta, StoryObj } from "@storybook/react";
import { OnboardingView, type OnboardingViewProps } from "../components/OnboardingView";
import { Sidebar } from "../components/Sidebar";
import { MOCK_DOCTOR_DEGRADED, MOCK_DOCTOR_OK } from "./fixtures";

function OnboardingFrame(props: OnboardingViewProps) {
  const okCount = props.doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const total = props.doctor?.checks.length ?? 0;
  return (
    <div className="app-shell">
      <Sidebar
        cabins={[]}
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
    onOpenCreate: () => {},
    onOpenMcp: () => {},
    onOpenEnv: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof OnboardingFrame>;

export const 首次安装_环境待初始化: Story = {};

export const 环境与Agent已就绪_等待创建首舱: Story = {
  args: {
    doctor: MOCK_DOCTOR_OK,
    configuredClientsCount: 2,
    skillInstalledCount: 2,
  },
};
