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

export const 命中宿主机本地代理保护_长文案防裁切: Story = {
  args: {
    doctor: {
      ...MOCK_DOCTOR_OK,
      checks: [
        ...MOCK_DOCTOR_OK.checks,
        {
          id: "host_proxy",
          label: "宿主机代理保护",
          status: "warn",
          detail:
            "检测到活跃本地代理 127.0.0.1:7890（默认阻止高风险冷启动 · 进程: FlClash, FlClashCore）",
          hint: "建议优先复用已在运行的计算舱；若确认本次自举测试已做好应对或可容忍代理波动，可显式传入 --allow-proxy-risk（MCP: allow_proxy_risk=true 或 CABIN_ALLOW_PROXY_RISK=1）放行；放行后若启动期间或之后原代理中断，Cabin 仍会立即阻止后续测试。",
        },
      ],
    },
  },
};
