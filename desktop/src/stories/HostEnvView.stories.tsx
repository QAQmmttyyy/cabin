import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { HostEnvView, type HostEnvViewProps } from "../components/HostEnvView";
import { Sidebar } from "../components/Sidebar";
import {
  MOCK_BOOTSTRAP_REPORT,
  MOCK_CABIN_RUNNING,
  MOCK_DOCTOR_DEGRADED,
  MOCK_DOCTOR_OK,
} from "./fixtures";

function EnvFrame(props: HostEnvViewProps) {
  const [report, setReport] = useState(props.bootstrapReport);
  const okCount = props.doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const total = props.doctor?.checks.length ?? 0;
  return (
    <div className="app-shell">
      <Sidebar
        cabins={[MOCK_CABIN_RUNNING]}
        nav={{ kind: "env" }}
        busy={false}
        configuredClientsCount={1}
        envOkCount={okCount}
        envTotal={total}
        activeCount={1}
        maxActive={1}
        hostMemoryGb={props.doctor?.host_memory_gb}
        diskFreeGb={props.doctor?.disk_free_gb}
        onSelectNav={() => {}}
        onRefresh={() => {}}
        onOpenCreate={() => {}}
      />
      <main className="main">
        <HostEnvView
          {...props}
          bootstrapReport={report}
          onBootstrap={() => setReport(MOCK_BOOTSTRAP_REPORT)}
        />
      </main>
    </div>
  );
}

const meta: Meta<typeof EnvFrame> = {
  title: "宿主机/HostEnvView",
  component: EnvFrame,
  args: {
    doctor: MOCK_DOCTOR_OK,
    bootstrapReport: null,
    loading: false,
    busy: false,
    onRefresh: () => {},
    onBootstrap: () => {},
    onCopyHint: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof EnvFrame>;

export const 全部就绪_8项通过: Story = {};

export const 一键初始化完成结果态: Story = {
  args: {
    bootstrapReport: MOCK_BOOTSTRAP_REPORT,
  },
};

export const 缺少系统镜像与磁盘预警: Story = {
  args: {
    doctor: MOCK_DOCTOR_DEGRADED,
  },
};
