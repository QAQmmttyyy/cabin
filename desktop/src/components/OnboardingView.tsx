import { IconCheckCircle, IconCopy, IconPlug, IconPlus, IconRefresh } from "../Icons";
import type { DoctorReport } from "../types";
import { firstRunStep } from "../utils";

export interface OnboardingViewProps {
  doctor?: DoctorReport;
  configuredClientsCount: number;
  skillInstalledCount: number;
  bootstrapping?: boolean;
  onBootstrap: () => void;
  preparing?: boolean;
  onPrepare: (kind: "engine" | "image") => void;
  onOpenCreate: () => void;
  onOpenMcp: () => void;
  onOpenEnv: () => void;
  onRefresh: () => void;
  onCopy: (text: string) => void;
}

export function OnboardingView({
  doctor, configuredClientsCount, skillInstalledCount, bootstrapping,
  onBootstrap, onOpenCreate, onOpenMcp, onOpenEnv, onRefresh, onCopy, preparing, onPrepare,
}: OnboardingViewProps) {
  const step = firstRunStep(doctor);
  const ready = step === "ready";
  const unavailable = doctor && !doctor.inventory_available && doctor.registered_cabins > 0;
  const hint = doctor?.checks.find(c => c.id === (step === "engine" ? "tart" : "base_images"))?.hint;
  const command = step === "engine" && hint?.startsWith("brew install ") ? hint
    : step === "image" && hint?.startsWith("tart pull ") ? `TART_NO_AUTO_PRUNE=1 ${hint}` : null;
  const canPrepare = command && doctor?.registered_cabins === 0 && !doctor.running_vms.length;
  const [title, detail] = {
    unknown: ["暂时无法检查环境", "请重新检测，或打开环境检查查看原因。"],
    engine: ["未找到可用的 Tart", command ? "可使用已安装的 Homebrew 准备运行环境，或在终端执行下方命令。没有 Homebrew？可从 tart.run 手动安装。" : hint || "请检查运行环境后重新检测。"],
    inventory: ["暂时无法读取计算舱列表", "运行环境已安装，但未能确认计算舱和系统镜像的状态。请重新检测。"],
    blocked: ["需要检查本机环境", doctor?.checks.find(c => c.id !== "base_images" && c.status === "error")?.detail],
    key: ["准备连接密钥", doctor?.checks.find(c => c.id === "ssh_key")?.detail],
    image: ["准备 macOS 系统镜像", "下载前可先查看镜像大小和磁盘余量。也可以复制命令到终端执行。下载不会启动计算舱或授予登录权限。"],
    ready: ["可以创建计算舱", "已找到系统镜像和本机密钥。首次启动时会实际验证登录连接。"],
  }[step];

  return (
    <div className="main-body">
      <div className="main-body-inner onboarding-wrap">
        <div className="onboarding-hero">
          <div className="onboarding-kicker">Cabin</div>
          <h1 className="onboarding-title">{unavailable ? "暂时无法确认计算舱状态" : "为 AI 准备一台独立工作的 Mac"}</h1>
          <p className="onboarding-sub">{unavailable
            ? `已登记 ${doctor.registered_cabins} 台计算舱。请先恢复环境检查，无需重新创建。`
            : "让 AI 在独立的 macOS 环境中开发和测试，不占用你的键盘、鼠标和桌面。"}</p>
        </div>
        <div className="onboarding-steps">
          <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className={`step-badge ${ready ? "done" : ""}`}>{ready ? <IconCheckCircle size={13} /> : "1"}</span>
              <span className="step-title">{title}</span>
            </div>
            <p className="step-desc">{detail}</p>
            {command && <div className="step-command">
              <code>{command}</code>
              <button className="btn btn-sm" onClick={() => onCopy(command)}><IconCopy size={12} />复制命令</button>
            </div>}
            <div className="step-actions">
              {canPrepare && (step === "image" || step === "engine") && <button className="btn btn-sm btn-primary" disabled={bootstrapping || preparing} onClick={() => onPrepare(step)}>
                {step === "image" ? "查看下载大小" : "使用 Homebrew 安装"}
              </button>}
              {step === "key" && <button className="btn btn-sm btn-primary" disabled={bootstrapping} onClick={onBootstrap}>
                {bootstrapping ? "正在准备…" : "初始化本机环境"}
              </button>}
              {!ready && <button className="btn btn-sm" onClick={onRefresh} disabled={bootstrapping}><IconRefresh size={12} />重新检测</button>}
              <button className="btn btn-sm btn-ghost" onClick={onOpenEnv}>查看环境检查</button>
            </div>
          </div>
          {!unavailable && <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className="step-badge">2</span>
              <span className="step-title">创建第一台计算舱</span>
            </div>
            <p className="step-desc">{ready ? "为项目取个名字，选择使用场景。声音和剪贴板默认与这台 Mac 隔离。" : "完成上面的准备后，就可以为项目创建独立环境。"}</p>
            {ready && <div className="step-actions">
              <button className="btn btn-sm btn-primary" onClick={onOpenCreate}><IconPlus size={13} />新建计算舱</button>
            </div>}
          </div>}
          <div className="onboarding-card">
            <div className="onboarding-step-head">
              <span className={`step-badge ${configuredClientsCount ? "done" : ""}`}>{configuredClientsCount ? <IconCheckCircle size={13} /> : <IconPlug size={13} />}</span>
              <span className="step-title">接入 AI 助手</span>
              <span className="step-status">{configuredClientsCount ? `已配置 ${configuredClientsCount} 个客户端` : "可选"}</span>
            </div>
            <p className="step-desc">{!configuredClientsCount && skillInstalledCount > 0 ? "已安装使用指南（Skill），尚未检测到已配置的 MCP 客户端。" : "通过 MCP 让 AI 直接使用计算舱，或复制接入说明交给助手。"}</p>
            <div className="step-actions"><button className="btn btn-sm" onClick={onOpenMcp}>配置 AI 助手</button></div>
          </div>
        </div>
      </div>
    </div>
  );
}
