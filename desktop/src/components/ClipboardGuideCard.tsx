import { useState } from "react";
import { IconClipboard, IconCopy, IconDisplay, IconFolder } from "../Icons";

export type GuideSectionTab = "takeover" | "clipboard";

export interface ClipboardGuideCardProps {
  isolateClipboard: boolean;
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
          <span className="guide-head-hint">macOS 原生屏幕共享</span>
        ) : (
          <span className={`status-tag ${isolateClipboard ? "ok" : "warn"}`}>
            <span className={`dot ${isolateClipboard ? "running" : "warn"}`} />
            {isolateClipboard ? "后台已隔离" : "后台已共享"}
          </span>
        )}
      </div>

      {activeTab === "takeover" ? (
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
                填写凭据登录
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
                    onClick={() => onCopyText(vncPassword, "已复制接管密码")}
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
                <div className="mini-keys-caption">原生快捷键 · 关窗不中断</div>
              </div>
            </div>
            <div className="guide-step-meta">
              <div className="guide-step-title">
                <span className="guide-num">3</span>
                开始操控桌面
              </div>
              <p className="guide-step-desc">
                完整保留快捷键与中文输入；只需围观时用左侧「实时画面」即可。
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
                  <span className="guide-switch-name">Cabin 后台隔离开关</span>
                  <span className="guide-switch-sub">
                    {isolateClipboard
                      ? "虚拟化底层已阻断，后台 Agent 复制不污染宿主机"
                      : "虚拟化底层已互通，舱内复制会同步到宿主机，注意防覆盖"}
                  </span>
                </div>
                <span
                  className={`mini-pill ${isolateClipboard ? "ok" : "warn"}`}
                >
                  {isolateClipboard ? "已隔离" : "已共享"}
                </span>
              </div>

              <div className="guide-switch-row">
                <div className="guide-switch-main">
                  <span className="guide-switch-name">
                    屏幕共享「使用共享的剪贴板」
                  </span>
                  <span className="guide-switch-sub">
                    仅接管窗口打开期间生效，由 macOS 独立记忆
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
                <span className="mini-menu-desc">勾=双向同步 · 关=隔离</span>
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
