import { IconClipboard, IconCopy, IconExternal, IconFolder } from "../Icons";

export interface ClipboardGuideCardProps {
  isolateClipboard: boolean;
  running: boolean;
  onOpenSystemScreenSharing: () => void;
  onOpenArtifacts: () => void;
  onCopyText?: (text: string, label: string) => void;
}

const GUEST_INBOX_PATH = "/Volumes/My Shared Files/inbox";

export function ClipboardGuideCard({
  isolateClipboard,
  running,
  onOpenSystemScreenSharing,
  onOpenArtifacts,
  onCopyText,
}: ClipboardGuideCardProps) {
  return (
    <section className="clip-guide-card" aria-label="剪贴板与跨舱传输指南">
      <div className="clip-guide-head">
        <div className="clip-guide-title-wrap">
          <IconClipboard size={14} />
          <span className="clip-guide-title">剪贴板与跨舱传输指南</span>
        </div>
        <span className={`status-tag ${isolateClipboard ? "ok" : "warn"}`}>
          <span className={`dot ${isolateClipboard ? "running" : "warn"}`} />
          {isolateClipboard ? "剪贴板已隔离 · 保护宿主机" : "已开启剪贴板共享"}
        </span>
      </div>

      {/* 图解区：宿主机 ↔ 屏幕共享编辑菜单 ↔ 计算舱 */}
      <div className="clip-diagram-wrap">
        <svg
          className="clip-diagram-svg"
          viewBox="0 0 680 154"
          role="img"
          aria-label="宿主机与计算舱剪贴板隔离及系统屏幕共享编辑菜单操作示意图"
        >
          {/* 左侧：宿主机 */}
          <rect
            x="10"
            y="18"
            width="166"
            height="118"
            rx="10"
            fill="#ffffff"
            stroke="rgba(0,0,0,0.13)"
            strokeWidth="1"
          />
          <rect
            x="10"
            y="18"
            width="166"
            height="24"
            rx="10"
            fill="#f4f4f5"
          />
          <rect x="10" y="32" width="166" height="10" fill="#f4f4f5" />
          <circle cx="24" cy="30" r="3" fill="rgba(0,0,0,0.22)" />
          <circle cx="34" cy="30" r="3" fill="rgba(0,0,0,0.15)" />
          <circle cx="44" cy="30" r="3" fill="rgba(0,0,0,0.15)" />
          <text
            x="104"
            y="34"
            textAnchor="middle"
            fontSize="10.5"
            fontWeight="600"
            fill="#18181b"
          >
            宿主机 macOS
          </text>
          <rect
            x="24"
            y="54"
            width="138"
            height="34"
            rx="6"
            fill="#f8f8f9"
            stroke="rgba(0,0,0,0.09)"
          />
          <text x="93" y="69" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#18181b">
            你的宿主机剪贴板
          </text>
          <text x="93" y="82" textAnchor="middle" fontSize="9.5" fill="#71717a">
            ⌘C / ⌘V 始终安全无污染
          </text>
          <text x="93" y="114" textAnchor="middle" fontSize="9.5" fill="#71717a">
            工作代码 · 密码 · 文稿
          </text>

          {/* 右侧：计算舱 */}
          <rect
            x="504"
            y="18"
            width="166"
            height="118"
            rx="10"
            fill="#ffffff"
            stroke="rgba(0,0,0,0.13)"
            strokeWidth="1"
          />
          <rect
            x="504"
            y="18"
            width="166"
            height="24"
            rx="10"
            fill="#18181b"
          />
          <rect x="504" y="32" width="166" height="10" fill="#18181b" />
          <circle cx="518" cy="30" r="3" fill="rgba(255,255,255,0.45)" />
          <circle cx="528" cy="30" r="3" fill="rgba(255,255,255,0.28)" />
          <circle cx="538" cy="30" r="3" fill="rgba(255,255,255,0.28)" />
          <text
            x="600"
            y="34"
            textAnchor="middle"
            fontSize="10.5"
            fontWeight="600"
            fill="#ffffff"
          >
            隔离计算舱 macOS
          </text>
          <rect
            x="518"
            y="54"
            width="138"
            height="34"
            rx="6"
            fill="#f8f8f9"
            stroke="rgba(0,0,0,0.09)"
          />
          <text x="587" y="69" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#18181b">
            舱内独立剪贴板
          </text>
          <text x="587" y="82" textAnchor="middle" fontSize="9.5" fill="#71717a">
            AI Agent 自由复制粘贴
          </text>
          <text x="587" y="114" textAnchor="middle" fontSize="9.5" fill="#71717a">
            GUI 自动化 · 测试脚本
          </text>

          {/* 左右连线 */}
          <line
            x1="176"
            y1="72"
            x2="218"
            y2="72"
            stroke="rgba(0,0,0,0.24)"
            strokeWidth="1.3"
            strokeDasharray={isolateClipboard ? "3 3" : "none"}
          />
          <line
            x1="462"
            y1="72"
            x2="504"
            y2="72"
            stroke="rgba(0,0,0,0.24)"
            strokeWidth="1.3"
            strokeDasharray={isolateClipboard ? "3 3" : "none"}
          />

          {/* 中央：macOS 系统「屏幕共享」菜单栏实操示意 */}
          <rect
            x="218"
            y="10"
            width="244"
            height="134"
            rx="10"
            fill="#ffffff"
            stroke="rgba(0,0,0,0.16)"
            strokeWidth="1"
          />
          {/* 模拟 macOS 顶部菜单条 */}
          <rect x="218" y="10" width="244" height="24" rx="10" fill="#f4f4f5" />
          <rect x="218" y="24" width="244" height="10" fill="#f4f4f5" />
          <text x="231" y="26" fontSize="10" fontWeight="600" fill="#52525b">
            屏幕共享
          </text>
          <text x="280" y="26" fontSize="10" fill="#71717a">
            文件
          </text>
          <rect x="306" y="14" width="34" height="16" rx="4" fill="#18181b" />
          <text x="323" y="25.5" textAnchor="middle" fontSize="10" fontWeight="600" fill="#ffffff">
            编辑
          </text>
          <text x="348" y="26" fontSize="10" fill="#71717a">
            显示
          </text>
          <text x="378" y="26" fontSize="10" fill="#71717a">
            窗口
          </text>

          {/* 模拟「编辑」下拉菜单 */}
          <rect
            x="284"
            y="38"
            width="164"
            height="94"
            rx="7"
            fill="#fafafa"
            stroke="rgba(0,0,0,0.14)"
          />
          <rect x="290" y="44" width="152" height="24" rx="5" fill="#18181b" />
          <text x="300" y="59.5" fontSize="10.5" fontWeight="600" fill="#ffffff">
            ✓ 使用共享剪贴板
          </text>
          <text x="300" y="83" fontSize="10.5" fill="#18181b">
            获取剪贴板（舱 → 宿主机）
          </text>
          <line x1="294" y1="92" x2="438" y2="92" stroke="rgba(0,0,0,0.08)" />
          <text x="300" y="109" fontSize="10.5" fill="#18181b">
            发送剪贴板（宿主机 → 舱）
          </text>
          <text x="300" y="124" fontSize="9" fill="#71717a">
            打开系统屏幕共享即可按需触发
          </text>

          {/* 左侧标注胶囊 */}
          <rect
            x="226"
            y="50"
            width="50"
            height="68"
            rx="6"
            fill="#f8f8f9"
            stroke="rgba(0,0,0,0.08)"
          />
          <text x="251" y="72" textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#18181b">
            {isolateClipboard ? "默认" : "已开"}
          </text>
          <text x="251" y="86" textAnchor="middle" fontSize="9.5" fontWeight="600" fill={isolateClipboard ? "#15803d" : "#b45309"}>
            {isolateClipboard ? "隔离" : "共享"}
          </text>
          <text x="251" y="104" textAnchor="middle" fontSize="8.5" fill="#71717a">
            可控闸门
          </text>
        </svg>
      </div>

      {/* 三步清晰指引（无省略号裁切） */}
      <div className="clip-steps-grid">
        <div className="clip-step">
          <div className="clip-step-head">
            <span className="clip-step-num">1</span>
            <span className="clip-step-title">平时自动隔离</span>
          </div>
          <p className="clip-step-desc">
            计算舱后台运行时，舱内与宿主机剪贴板默认完全隔离，AI Agent 在舱内复制内容不会冲掉你宿主机刚复制的文本。
          </p>
        </div>

        <div className="clip-step">
          <div className="clip-step-head">
            <span className="clip-step-num">2</span>
            <span className="clip-step-title">屏幕共享内按需互传</span>
          </div>
          <p className="clip-step-desc">
            进入系统「屏幕共享」后，在顶部菜单栏点 <strong>编辑</strong>：临时互传选「获取/发送剪贴板」，持续互通勾选「使用共享剪贴板」。
          </p>
          {running && (
            <div className="clip-step-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenSystemScreenSharing}
              >
                <IconExternal size={11} />
                打开屏幕共享
              </button>
            </div>
          )}
        </div>

        <div className="clip-step">
          <div className="clip-step-head">
            <span className="clip-step-num">3</span>
            <span className="clip-step-title">文件与长代码走收件箱</span>
          </div>
          <p className="clip-step-desc">
            需要跨舱传文件、截图或大段配置时，直接放入共享收件箱即可在舱内{" "}
            <span className="mono">{GUEST_INBOX_PATH}</span> 立即读取。
          </p>
          <div className="clip-step-actions">
            <button type="button" className="btn btn-sm" onClick={onOpenArtifacts}>
              <IconFolder size={11} />
              打开收件箱
            </button>
            {onCopyText && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onCopyText(GUEST_INBOX_PATH, "已复制舱内收件箱路径")}
              >
                <IconCopy size={11} />
                复制舱内路径
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
