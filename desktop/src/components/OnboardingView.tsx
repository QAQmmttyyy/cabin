import { IconCheckCircle, IconPlug, IconPlus, IconServer } from "../Icons";
import type { DoctorReport } from "../types";

export interface OnboardingViewProps {
  doctor?: DoctorReport;
  configuredClientsCount: number;
  skillInstalledCount: number;
  bootstrapping?: boolean;
  onBootstrap: () => void;
  onOpenCreate: () => void;
  onOpenMcp: () => void;
  onOpenEnv: () => void;
}

export function OnboardingView({
  doctor,
  configuredClientsCount,
  skillInstalledCount,
  bootstrapping = false,
  onBootstrap,
  onOpenCreate,
  onOpenMcp,
  onOpenEnv,
}: OnboardingViewProps) {
  const envOk = doctor ? doctor.checks.every((c) => c.status === "ok") : false;
  const hasBase = (doctor?.available_bases.length ?? 0) > 0;
  const agentReady = configuredClientsCount > 0 || skillInstalledCount > 0;

  return (
    <div className="main-body">
      <div className="main-body-inner onboarding-wrap">
        <div className="onboarding-hero">
          <div className="onboarding-kicker">快速开始</div>
          <h1 className="onboarding-title">欢迎使用 Cabin 隔离计算舱</h1>
          <p className="onboarding-sub">
            为每个项目提供独立隔离的 macOS 环境——键鼠、屏幕、音频、剪贴板均与宿主机隔离。
            按以下三步准备就绪，即可交给 AI Agent 自主研发或随时人工接管验收。
          </p>
        </div>

        <div className="onboarding-steps">
          <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className={`step-badge ${envOk ? "done" : ""}`}>
                {envOk ? <IconCheckCircle size={13} /> : "1"}
              </span>
              <span className="step-title">宿主机环境与系统镜像</span>
              <span className="step-status">
                {envOk ? "已就绪" : hasBase ? "有待完善项" : "待拉取系统镜像"}
              </span>
            </div>
            <p className="step-desc">
              自动准备本地目录、免密密钥与通用 Agent Skill；并确认 Tart 虚拟化底座与 macOS 系统镜像就绪。
            </p>
            <div className="step-actions">
              <button
                type="button"
                className="btn btn-sm"
                disabled={bootstrapping}
                onClick={onBootstrap}
              >
                {bootstrapping ? "初始化中…" : "一键初始化本机环境"}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenEnv}>
                <IconServer size={13} />
                查看环境检查
              </button>
            </div>
          </div>

          <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className={`step-badge ${agentReady ? "done" : ""}`}>
                {agentReady ? <IconCheckCircle size={13} /> : "2"}
              </span>
              <span className="step-title">接入你的 AI Agent（MCP + Skill）</span>
              <span className="step-status">
                {agentReady
                  ? `已接 ${configuredClientsCount} 个客户端 · ${skillInstalledCount} 处 Skill`
                  : "推荐先接入"}
              </span>
            </div>
            <p className="step-desc">
              支持一键写入 Claude Code / Cursor / Codex 配置，或一键复制引导 Prompt 让任意 Agent 自己完成 MCP 与 Skill 接入。
            </p>
            <div className="step-actions">
              <button type="button" className="btn btn-sm" onClick={onOpenMcp}>
                <IconPlug size={13} />
                前往接入 Agent 与 Skill
              </button>
            </div>
          </div>

          <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className="step-badge">3</span>
              <span className="step-title">创建第一台隔离计算舱</span>
              <span className="step-status">可手动或交给 Agent</span>
            </div>
            <p className="step-desc">
              基于 APFS 写时复制秒级克隆，默认 2 核 4 GB、1440×900 屏幕与宿主机外网代理自动桥接。
            </p>
            <div className="step-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={onOpenCreate}
              >
                <IconPlus size={13} />
                立即新建计算舱
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
