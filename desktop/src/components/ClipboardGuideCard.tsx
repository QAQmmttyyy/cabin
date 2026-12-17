import { useState } from "react";
import { IconClipboard, IconCopy, IconDisplay, IconFolder } from "../Icons";

export type GuideSectionTab = "takeover" | "clipboard";

export interface ClipboardGuideCardProps {
  isolateClipboard?: boolean;
  native?: boolean;
  detachable?: boolean;
  windowRuntime?: boolean;
  running: boolean;
  sshUser?: string;
  vncPassword?: string;
  initialTab?: GuideSectionTab;
  onOpenSystemScreenSharing: () => void;
  onOpenArtifacts: () => void;
  onCopyText?: (text: string, label: string) => void;
}

export function ClipboardGuideCard({
  isolateClipboard,
  native,
  detachable,
  windowRuntime,
  running,
  sshUser = "admin",
  vncPassword = "admin",
  initialTab = "takeover",
  onOpenArtifacts,
  onCopyText,
}: ClipboardGuideCardProps) {
  const [activeTab, setActiveTab] = useState<GuideSectionTab>(initialTab);

  return (
    <section className="guide-card" aria-label="使用指南">
      <div className="guide-head">
        <div className="guide-head-left">
          <span className="guide-title">
            {activeTab === "takeover" ? (
              <IconDisplay size={14} />
            ) : (
              <IconClipboard size={14} />
            )}
            使用指南
          </span>
          <div className="guide-seg" role="tablist" aria-label="使用指南分类">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "takeover"}
              className={`guide-seg-btn ${activeTab === "takeover" ? "active" : ""}`}
              onClick={() => setActiveTab("takeover")}
            >
              手动接管
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "clipboard"}
              className={`guide-seg-btn ${activeTab === "clipboard" ? "active" : ""}`}
              onClick={() => setActiveTab("clipboard")}
            >
              剪贴板
            </button>
          </div>
        </div>

        {activeTab === "takeover" ? (
          <span className="guide-head-hint">{!running ? "尚未启动" : detachable ? "随时接管" : native ? "窗口运行" : "屏幕共享"}</span>
        ) : !running || isolateClipboard == null ? null : (
          <span className={`status-tag ${isolateClipboard ? "ok" : "warn"}`}>
            <span className={`dot ${isolateClipboard ? "running" : "warn"}`} />
            {isolateClipboard ? "当前已隔离" : "当前允许共享"}
          </span>
        )}
      </div>

      {activeTab === "takeover" && (!running || native) ? (
        <div className="guide-clip-pane">
          <p className="guide-step-desc">{detachable || (!running && windowRuntime)
            ? "启动后点「接管」进入桌面，不需要密码。关闭窗口后任务继续运行，再点「接管」回到原来的桌面。要结束运行，请点「停止」。"
            : native ? "点「接管」回到计算舱，不需要密码。本次关闭窗口会停止计算舱，暂时离开请最小化窗口。"
            : "点「启动计算舱」，选择「打开窗口，手动操作」，再点「启动并接管」。只想让任务自行运行，就选「后台运行」。"}</p>
          <p className="guide-step-desc">听不到声音？先检查「共享声音」和计算舱音量。共享声音会同时接入麦克风，录音仍需要授权。</p>
          <p className="guide-step-desc">声音和剪贴板设置会自动保存，下次启动生效。若要立即应用，请先保存工作再重启。</p>
        </div>
      ) : activeTab === "takeover" ? (
        <div className="guide-takeover-grid">
          {/* 步骤 1：凭据认证 */}
          <div className="guide-step-col">
            <div className="guide-visual" aria-hidden="true">
              <div className="mini-auth-box">
                <div className="mini-auth-row">
                  <span className="mini-auth-k">名称</span>
                  <span className="mini-auth-v mono">{sshUser}</span>
                </div>
                <div className="mini-auth-row">
                  <span className="mini-auth-k">密码</span>
                  <span className="mini-auth-v mono">•••••</span>
                </div>
                <div className="mini-auth-check">
                  <span className="mini-checkbox checked">✓</span>
                  <span>在钥匙串中记住</span>
                </div>
              </div>
            </div>
            <div className="guide-step-meta">
              <div className="guide-step-title">
                <span className="guide-num">1</span>
                输入账号与密码
              </div>
              <p className="guide-step-desc">
                点「屏幕共享」后填入账号 <span className="mono">{sshUser}</span>{" "}
                与密码；勾选记住后下次直连。
              </p>
              {onCopyText && (
                <div className="guide-step-foot">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onCopyText(vncPassword, "已复制屏幕共享密码")}
                  >
                    <IconCopy size={11} />
                    复制密码
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 步骤 2：模式选择 */}
          <div className="guide-step-col">
            <div className="guide-visual" aria-hidden="true">
              <div className="mini-mode-box">
                <div className="mini-mode-opt selected">
                  <span className="mini-radio on" />
                  <span className="mini-mode-name">标准</span>
                  <span className="mini-mode-tag ok">推荐</span>
                </div>
                <div className="mini-mode-opt muted">
                  <span className="mini-radio" />
                  <span className="mini-mode-name">高性能</span>
                  <span className="mini-mode-tag">不支持</span>
                </div>
              </div>
            </div>
            <div className="guide-step-meta">
              <div className="guide-step-title">
                <span className="guide-num">2</span>
                共享类型选「标准」
              </div>
              <p className="guide-step-desc">
                若弹出类型选择框请选 <strong>标准</strong>；虚拟机不支持「高性能」模式。
              </p>
            </div>
          </div>

          {/* 步骤 3：原生操控 */}
          <div className="guide-step-col">
            <div className="guide-visual" aria-hidden="true">
              <div className="mini-keys-box">
                <div className="mini-kbd-row">
                  <span className="mini-kbd">⌘</span>
                  <span className="mini-kbd">中文</span>
                  <span className="mini-kbd">⌥</span>
                </div>
                <div className="mini-keys-caption">关掉共享，任务继续</div>
              </div>
            </div>
            <div className="guide-step-meta">
              <div className="guide-step-title">
                <span className="guide-num">3</span>
                开始操控桌面
              </div>
              <p className="guide-step-desc">
                只想看一眼，点「截图一次」。{windowRuntime ? "下次启动后可直接点「接管」，关闭窗口不影响任务。" : "如果操作卡顿，下次启动时选「打开窗口」。"}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="guide-clip-grid">
          {/* 左栏：两处开关相互独立 */}
          <div className="guide-clip-pane">
            <div className="guide-pane-label">两处开关相互独立（不同步）</div>
            <div className="guide-switch-list">
              <div className="guide-switch-row">
                <div className="guide-switch-main">
                  <span className="guide-switch-name">计算舱的「共享剪贴板」</span>
                  <span className="guide-switch-sub">
                    {!running ? "上方开关决定下次从这里启动时是否共享。" : isolateClipboard == null ? "无法确认当前设置，请先刷新。" : isolateClipboard
                      ? "计算舱不会主动同步。若还在用屏幕共享，请同时检查它的开关。"
                      : "需要舱内同步工具。双向同步可能覆盖剪贴板，请勿复制密码。"}
                  </span>
                </div>
                {running && isolateClipboard != null && <span className={`mini-pill ${isolateClipboard ? "ok" : "warn"}`}>
                  {isolateClipboard ? "已隔离" : "允许共享"}
                </span>}
              </div>

              <div className="guide-switch-row">
                <div className="guide-switch-main">
                  <span className="guide-switch-name">
                    屏幕共享「使用共享的剪贴板」
                  </span>
                  <span className="guide-switch-sub">
                    仅在屏幕共享期间生效，设置由 macOS 单独保存
                  </span>
                </div>
                <span className="mini-pill neutral">独立控制</span>
              </div>
            </div>

            <div className="guide-inbox-bar">
              <span>传文件或大段内容直接用共享收件箱，不碰剪贴板</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenArtifacts}
              >
                <IconFolder size={11} />
                打开收件箱
              </button>
            </div>
          </div>

          {/* 右栏：屏幕共享「编辑」菜单速查 */}
          <div className="guide-clip-pane">
            <div className="guide-pane-label">
              屏幕共享顶部「编辑」菜单速查
            </div>
            <div className="mini-menu-card">
              <div className="mini-menu-item">
                <span className="mini-menu-left">
                  <span className="mini-checkbox" aria-hidden="true" />
                  <span className="mini-menu-name">使用共享的剪贴板</span>
                </span>
                <span className="mini-menu-desc">勾选后双向同步</span>
              </div>
              <div className="mini-menu-divider" />
              <div className="mini-menu-item">
                <span className="mini-menu-name">获取剪贴板</span>
                <span className="mini-menu-desc">舱内 → 宿主机</span>
              </div>
              <div className="mini-menu-item highlight">
                <span className="mini-menu-name">发送剪贴板</span>
                <span className="mini-menu-desc">宿主机 → 舱内</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
