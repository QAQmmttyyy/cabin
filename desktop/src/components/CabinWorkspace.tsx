import { useEffect, useRef, useState } from "react";
import {
  IconActivity,
  IconCamera,
  IconClock,
  IconCopy,
  IconDisplay,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconFolder,
  IconGlobe,
  IconKey,
  IconPlay,
  IconRefresh,
  IconShield,
  IconStop,
  IconTerminal,
  IconTrash,
} from "../Icons";
import { LiveDesktop } from "../LiveDesktop";
import { ClipboardGuideCard } from "./ClipboardGuideCard";
import type {
  BannerNotice,
  CabinEvent,
  CabinStatus,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  NetworkState,
} from "../types";
import {
  callerLabel,
  formatBaseImageLabel,
  formatDiskUsage,
  formatTime,
  getScenarioDisplay,
} from "../utils";

export type InspectorTab =
  | "overview"
  | "activity"
  | "snapshots"
  | "health"
  | "terminal";

export interface TerminalEntry {
  id: number;
  cwd: string;
  command: string;
  output: ExecOutput;
}

export interface CabinWorkspaceProps {
  cabin: CabinStatus;
  tab: InspectorTab;
  busyKey: string | null;
  banner: BannerNotice | null;
  lastSyncNotice?: string | null;
  activeCount: number;
  maxActive: number;
  runningOtherName?: string | null;
  thumbUrl?: string;
  liveTile?: EmbeddedVncSession;
  networkState?: NetworkState;
  guestHealth?: GuestHealth;
  events: CabinEvent[];
  termCwd: string;
  termEntries: TerminalEntry[];
  pinHudForPreview?: boolean;
  onTabChange: (tab: InspectorTab) => void;
  onDismissBanner: () => void;
  onStart: () => void;
  onStop: () => void;
  onToggleLiveTile: () => void;
  capturing?: boolean;
  onCaptureThumb: () => void;
  onOpenSystemScreenSharing: () => void;
  onOpenSshTerminal: () => void;
  onOpenArtifacts: () => void;
  onDelete: () => void;
  onHealNetwork: () => void;
  onRefreshEvents: () => void;
  onCreateSnapshot: (tag: string, note: string) => void;
  onRollbackSnapshot: (tag: string) => void;
  onProbeHealth: () => void;
  onExecCommand: (command: string) => void;
  onClearTerminal: () => void;
  onCopyText?: (text: string, label: string) => void;
}

const QUICK_COMMANDS = [
  { label: "ls -la", cmd: "ls -la" },
  { label: "df -h", cmd: "df -h /" },
  { label: "sw_vers", cmd: "sw_vers" },
  { label: "测外网", cmd: "curl -sI --max-time 6 https://www.google.com | head -n 2" },
];

export function CabinWorkspace({
  cabin,
  tab,
  busyKey,
  banner,
  lastSyncNotice,
  activeCount,
  maxActive,
  runningOtherName,
  thumbUrl,
  liveTile,
  networkState,
  guestHealth,
  events,
  termCwd,
  termEntries,
  pinHudForPreview = false,
  onTabChange,
  onDismissBanner,
  onStart,
  onStop,
  onToggleLiveTile,
  capturing,
  onCaptureThumb,
  onOpenSystemScreenSharing,
  onOpenSshTerminal,
  onOpenArtifacts,
  onDelete,
  onHealNetwork,
  onRefreshEvents,
  onCreateSnapshot,
  onRollbackSnapshot,
  onProbeHealth,
  onExecCommand,
  onClearTerminal,
  onCopyText,
}: CabinWorkspaceProps) {
  const [snapTag, setSnapTag] = useState("");
  const [snapNote, setSnapNote] = useState("");
  const [termCmd, setTermCmd] = useState("");
  const [termHistoryIdx, setTermHistoryIdx] = useState(-1);
  const [showVncPassword, setShowVncPassword] = useState(false);
  const termScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTermHistoryIdx(-1);
    setShowVncPassword(false);
  }, [cabin.name]);

  useEffect(() => {
    if (termScrollRef.current) {
      termScrollRef.current.scrollTop = termScrollRef.current.scrollHeight;
    }
  }, [termEntries.length, tab]);

  const isBusy = busyKey !== null;
  const isNetDegraded = cabin.running && networkState && !networkState.online;
  const scenario = getScenarioDisplay(cabin.blueprint);
  const diskText = formatDiskUsage(cabin.disk_size_gb, cabin.disk_quota_gb);
  const sshUser = cabin.ssh_user || "admin";
  const vncPassword = cabin.vnc_password || "admin";
  const maskedPassword = "•".repeat(Math.max(5, vncPassword.length));

  const submitCommand = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd || !cabin.running || isBusy) return;
    setTermCmd("");
    setTermHistoryIdx(-1);
    onExecCommand(cmd);
  };

  return (
    <>
      <header className="topbar" data-tauri-drag-region>
        <div className="topbar-left">
          <div className="topbar-title-row">
            <h1 className="topbar-title">{cabin.name}</h1>
            <span className={`status-tag ${cabin.running ? "ok" : "muted"}`}>
              <span className={`dot ${cabin.running ? "running" : "stopped"}`} />
              {cabin.running ? "运行中" : "已停止"}
            </span>
            {lastSyncNotice && (
              <span className="sync-pill" title="已与 MCP / CLI 状态实时同步">
                <span className="dot running" />
                {lastSyncNotice}
              </span>
            )}
          </div>
          <div className="topbar-meta">
            <span>{scenario.title}</span>
            <span>·</span>
            <span>镜像 {formatBaseImageLabel(cabin.base_image)}</span>
            {cabin.running && networkState && (
              <>
                <span>·</span>
                <span className={networkState.online ? "" : "status-tag warn"}>
                  {networkState.summary}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="topbar-actions">
          {cabin.running ? (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={isBusy}
                onClick={onOpenSystemScreenSharing}
                title="通过 macOS 原生屏幕共享窗口手动接管桌面"
              >
                <IconExternal size={13} />
                {busyKey === `desktop-${cabin.name}` ? "打开中…" : "接管桌面"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={isBusy}
                onClick={onStop}
              >
                <IconStop size={11} />
                {busyKey === `stop-${cabin.name}` ? "停止中…" : "停止"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isBusy}
              onClick={onStart}
            >
              <IconPlay size={12} />
              {busyKey === `start-${cabin.name}`
                ? "启动中…"
                : activeCount >= maxActive
                  ? "切换并启动"
                  : "启动计算舱"}
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={onOpenArtifacts}
            title="在访达中打开宿主机共享收件箱"
          >
            <IconFolder size={13} />
            收件箱
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={isBusy}
            onClick={onDelete}
            title="删除计算舱"
            aria-label="删除计算舱"
          >
            <IconTrash size={13} />
          </button>
        </div>
      </header>

      {/* 外网断开/降级显式自愈横幅（正常联网态绝不显示，无冗余干扰） */}
      {isNetDegraded && (
        <div className="net-alert-wrap">
          <div className="net-alert-strip" role="alert">
            <div className="net-alert-left">
              <span className="dot warn" />
              <div>
                <div className="net-alert-title">舱内外网连接异常</div>
                <div className="net-alert-desc">{networkState.summary}</div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busyKey === `net-${cabin.name}`}
              onClick={onHealNetwork}
            >
              <IconGlobe size={12} />
              {busyKey === `net-${cabin.name}` ? "正在重连…" : "重新连接外网"}
            </button>
          </div>
        </div>
      )}

      {banner && (
        <div className="toast-wrap">
          <div className={`toast ${banner.kind}`}>
            <span className="toast-text">{banner.text}</span>
            <div className="toast-actions">
              {banner.actionLabel && banner.onAction && (
                <button
                  type="button"
                  className="btn btn-sm toast-action-btn"
                  onClick={banner.onAction}
                >
                  <IconCopy size={11} />
                  {banner.actionLabel}
                </button>
              )}
              <button
                type="button"
                className="btn-icon"
                style={{ width: 22, height: 22 }}
                onClick={onDismissBanner}
                aria-label="关闭提示"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 独立滚动容器（WebKit 安全防裁切结构：内部 .main-body-inner 子项不收缩） */}
      <div className="main-body">
        <div className="main-body-inner">
          <div className="hero-viewport">
            {cabin.running ? (
              liveTile ? (
                <div className="hero-media-layer">
                  <LiveDesktop
                    session={liveTile}
                    className="hero-live"
                    onDoubleClick={onOpenSystemScreenSharing}
                  />
                </div>
              ) : thumbUrl ? (
                <div className="hero-media-layer">
                  <img
                    src={thumbUrl}
                    alt={`${cabin.name} 上次截图`}
                    onLoad={({ currentTarget: img }) => {
                      img.alt = `${cabin.name} 上次截图 ${img.naturalWidth}×${img.naturalHeight}`;
                    }}
                    className="hero-thumb-img"
                    onClick={onOpenSystemScreenSharing}
                    title="点击通过 macOS 系统屏幕共享接管桌面"
                  />
                </div>
              ) : (
                <div className="viewport-standby">
                  <div className="standby-title">计算舱正在运行</div>
                  <div className="standby-sub">
                    {cabin.preview_isolated
                      ? "此舱不接收旧版本写入的截图。使用旧版时请升级 CLI 并重启旧 MCP，或点「截图一次」。"
                      : "不自动截图。点「实时画面」查看，或「接管桌面」操作。"}
                  </div>
                </div>
              )
            ) : (
              <div className="viewport-standby">
                <div className="standby-title">计算舱已停止</div>
                <div className="standby-sub">
                  {activeCount >= maxActive && runningOtherName
                    ? `当前宿主机活跃配额已满（${runningOtherName} 运行中）。点击启动将优雅停止旧舱后静默拉起。`
                    : "已完全释放宿主机内存与硬件资源，启动后自动恢复后台无窗硬件四隔离。"}
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{
                    marginTop: 6,
                    background: "rgba(255,255,255,0.12)",
                    color: "#fff",
                    borderColor: "rgba(255,255,255,0.18)",
                  }}
                  disabled={isBusy}
                  onClick={onStart}
                >
                  <IconPlay size={12} />
                  {activeCount >= maxActive ? "切换并启动" : "启动计算舱"}
                </button>
              </div>
            )}

            {cabin.running && (
              <div
                className={`viewport-hud ${liveTile || !thumbUrl || pinHudForPreview ? "pinned" : ""}`}
              >
                <div className="hud-pill">
                  <span className="dot running" />
                  <span>{liveTile ? "实时画面" : thumbUrl ? "上次截图" : "运行中"}</span>
                  {cabin.ip && (
                    <>
                      <span>·</span>
                      <span className="mono">{cabin.ip}</span>
                    </>
                  )}
                </div>
                <div className="hud-actions">
                  <button
                    type="button"
                    className={`hud-btn ${liveTile ? "active" : ""}`}
                    onClick={onToggleLiveTile}
                  >
                    <IconEye size={12} />
                    {liveTile ? "退出实时画面" : "实时画面"}
                  </button>
                  {!liveTile && (
                    <button
                      type="button"
                      className="hud-btn"
                      disabled={capturing}
                      onClick={onCaptureThumb}
                      title="仅截取一次，舱内 macOS 可能会询问录屏权限"
                    >
                      <IconCamera size={12} />
                      {capturing ? "截图中…" : "截图一次"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="hud-btn primary"
                    onClick={onOpenSystemScreenSharing}
                    title="通过 macOS 原生屏幕共享窗口手动接管桌面"
                  >
                    <IconExternal size={12} />
                    接管桌面
                  </button>
                </div>
              </div>
            )}
          </div>

          <nav className="tabbar" aria-label="计算舱详情面板">
            <button
              type="button"
              className={`tab-btn ${tab === "overview" ? "active" : ""}`}
              onClick={() => onTabChange("overview")}
            >
              <IconDisplay size={13} />
              概览
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "activity" ? "active" : ""}`}
              onClick={() => onTabChange("activity")}
            >
              <IconActivity size={13} />
              活动日志
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "snapshots" ? "active" : ""}`}
              onClick={() => onTabChange("snapshots")}
            >
              <IconClock size={13} />
              快照 ({cabin.snapshots.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "health" ? "active" : ""}`}
              onClick={() => onTabChange("health")}
            >
              <IconShield size={13} />
              环境体检
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "terminal" ? "active" : ""}`}
              onClick={() => onTabChange("terminal")}
            >
              <IconTerminal size={13} />
              终端
            </button>
          </nav>

          {tab === "overview" && (
            <>
              <div className="group-card">
                <div className="group-row">
                  <span className="group-row-label">虚拟实例与使用场景</span>
                  <span className="group-row-value">
                    <span>{scenario.title}</span>
                    <span style={{ color: "var(--ink-tertiary)" }}>·</span>
                    <span className="mono">{cabin.vm_name}</span>
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">计算资源与磁盘占用</span>
                  <span className="group-row-value mono">
                    {cabin.cpu} 核 CPU · {(cabin.memory_mb / 1024).toFixed(1)} GB 内存 · 磁盘{" "}
                    {diskText}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">内网地址与外网状态</span>
                  <span className="group-row-value">
                    <span className="mono">{cabin.ip || "未运行"}</span>
                    {cabin.running && networkState && (
                      <>
                        <span
                          className={`status-tag ${networkState.online ? "ok" : "warn"}`}
                        >
                          <span
                            className={`dot ${networkState.online ? "running" : "warn"}`}
                          />
                          {networkState.summary}
                        </span>
                        {!networkState.online && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyKey === `net-${cabin.name}`}
                            onClick={onHealNetwork}
                          >
                            {busyKey === `net-${cabin.name}` ? "重连中…" : "重新连接"}
                          </button>
                        )}
                      </>
                    )}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">
                    手动接管凭据（macOS 屏幕共享）
                    <span className="group-row-hint">
                      {cabin.vnc_url
                        ? `${cabin.vnc_url} · 弹窗认证填下方凭据，类型选「标准」`
                        : "启动计算舱后点击「接管桌面」拉起 macOS 原生屏幕共享窗口"}
                    </span>
                  </span>
                  <span className="group-row-value cred-value-wrap">
                    <span className="cred-chip">
                      <span className="cred-k">账号</span>
                      <span className="mono cred-v">{sshUser}</span>
                    </span>
                    <span className="cred-chip">
                      <IconKey size={11} />
                      <span className="cred-k">密码</span>
                      <span
                        className="mono cred-v"
                        data-testid="vnc-password-value"
                      >
                        {showVncPassword ? vncPassword : maskedPassword}
                      </span>
                      <button
                        type="button"
                        className="cred-icon-btn"
                        onClick={() => setShowVncPassword((v) => !v)}
                        title={showVncPassword ? "隐藏密码" : "显示密码"}
                        aria-label={showVncPassword ? "隐藏密码" : "显示密码"}
                      >
                        {showVncPassword ? (
                          <IconEyeOff size={12} />
                        ) : (
                          <IconEye size={12} />
                        )}
                      </button>
                    </span>
                    {onCopyText && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          onCopyText(vncPassword, "已复制接管密码")
                        }
                      >
                        <IconCopy size={11} />
                        复制密码
                      </button>
                    )}
                    {cabin.running && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={onOpenSystemScreenSharing}
                      >
                        <IconExternal size={11} />
                        接管
                      </button>
                    )}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">
                    硬件隔离策略
                    <span className="group-row-hint">
                      后台剪贴板设置仅作用于虚拟化底层，与屏幕共享窗口开关相互独立
                    </span>
                  </span>
                  <span className="group-row-value">
                    无窗后台 · {cabin.isolate_audio ? "音频隔离" : "共享音频"} ·{" "}
                    {cabin.isolate_clipboard ? "后台剪贴板隔离" : "后台剪贴板共享"}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">
                    宿主机 ↔ 舱内共享收件箱
                    <span className="group-row-hint">
                      舱内挂载路径：/Volumes/My Shared Files/inbox
                    </span>
                  </span>
                  <span className="group-row-value">
                    <span className="mono">{cabin.artifacts_dir}</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={onOpenArtifacts}
                    >
                      在访达中显示
                    </button>
                  </span>
                </div>
              </div>

              <ClipboardGuideCard
                isolateClipboard={cabin.isolate_clipboard}
                running={cabin.running}
                sshUser={sshUser}
                vncPassword={vncPassword}
                onOpenSystemScreenSharing={onOpenSystemScreenSharing}
                onOpenArtifacts={onOpenArtifacts}
                onCopyText={onCopyText}
              />
            </>
          )}

          {tab === "activity" && (
            <div className="group-card">
              <div className="section-inline-head">
                <span className="section-title">
                  跨通道实时审计流（MCP · CLI · 总控台 · 守护）
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onRefreshEvents}
                >
                  <IconRefresh size={12} />
                  刷新
                </button>
              </div>
              {events.length === 0 ? (
                <div className="empty-inline">
                  暂无活动记录——通过 MCP、CLI 或本窗口操作该计算舱后会自动记录在此。
                </div>
              ) : (
                events.map((ev, idx) => (
                  <div className="event-row" key={`${ev.ts}-${idx}`}>
                    <span className="event-caller">{callerLabel(ev.caller)}</span>
                    <div className="event-main">
                      <div className="event-summary">
                        <span
                          className={`dot ${ev.ok ? "running" : "error"}`}
                          style={{ marginRight: 6 }}
                        />
                        {ev.summary}
                      </div>
                      <div className="event-sub">{ev.action}</div>
                    </div>
                    <div className="event-time">
                      <div>{formatTime(ev.ts)}</div>
                      {ev.duration_ms > 0 && <div>{ev.duration_ms}ms</div>}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "snapshots" && (
            <div>
              <div className="inline-form">
                <input
                  className="input"
                  placeholder="快照名称，例如 before-refactor"
                  value={snapTag}
                  onChange={(e) => setSnapTag(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="备注（可选）"
                  value={snapNote}
                  onChange={(e) => setSnapNote(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!snapTag.trim() || isBusy}
                  onClick={() => {
                    onCreateSnapshot(snapTag.trim(), snapNote.trim());
                    setSnapTag("");
                    setSnapNote("");
                  }}
                >
                  {busyKey === `snap-${cabin.name}` ? "创建中…" : "创建快照"}
                </button>
              </div>
              <div className="group-card">
                {cabin.snapshots.length === 0 ? (
                  <div className="empty-inline">
                    暂无快照——建议在高风险改动或升级系统前创建一个 APFS 秒级还原点。
                  </div>
                ) : (
                  cabin.snapshots.map((s) => (
                    <div className="group-row" key={s.tag}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{s.tag}</div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: "var(--ink-tertiary)",
                            marginTop: 2,
                          }}
                        >
                          {s.note || "无备注"} · {formatTime(s.created_at)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => onRollbackSnapshot(s.tag)}
                      >
                        回滚到此快照
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "health" && (
            <div>
              <div className="section-head">
                <span className="section-title">
                  {guestHealth
                    ? `舱内系统 macOS ${guestHealth.macos_version}`
                    : "舱内运行环境与工具链检测"}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!cabin.running || busyKey === `health-${cabin.name}`}
                  onClick={onProbeHealth}
                >
                  <IconRefresh size={12} />
                  {busyKey === `health-${cabin.name}` ? "检测中…" : "重新体检"}
                </button>
              </div>
              {!cabin.running ? (
                <div className="group-card">
                  <div className="empty-inline">请先启动计算舱后再执行舱内环境体检。</div>
                </div>
              ) : guestHealth ? (
                <div className="group-card">
                  {guestHealth.checks.map((c) => (
                    <div className="check-row" key={c.id}>
                      <div className="check-row-head">
                        <span className="check-row-label">{c.label}</span>
                        <span
                          className={`check-row-status status-tag ${
                            c.status === "ok"
                              ? "ok"
                              : c.status === "warn"
                                ? "warn"
                                : "err"
                          }`}
                        >
                          <span
                            className={`dot ${
                              c.status === "ok"
                                ? "running"
                                : c.status === "warn"
                                  ? "warn"
                                  : "error"
                            }`}
                          />
                          <span>{c.detail}</span>
                        </span>
                      </div>
                      {c.hint && (
                        <div className="check-row-hint">
                          <span>{c.hint}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="group-card">
                  <div className="empty-inline">正在通过复用 SSH 通道检测舱内环境…</div>
                </div>
              )}
            </div>
          )}

          {tab === "terminal" && (
            <div className="term-console">
              <div className="term-console-head">
                <div className="term-head-identity">
                  <span className={`dot ${cabin.running ? "running" : "stopped"}`} />
                  <span className="term-host">
                    {sshUser}@{cabin.name}
                  </span>
                  <span className="term-cwd-pill" title="当前工作目录（支持 cd 切换）">
                    {termCwd}
                  </span>
                  {cabin.ip && <span className="term-ip">{cabin.ip}</span>}
                </div>
                <div className="term-head-actions">
                  <button
                    type="button"
                    className="term-head-btn"
                    disabled={!cabin.running}
                    onClick={onOpenSshTerminal}
                    title="拉起 macOS 原生 Terminal.app 直连舱内交互式 Shell"
                  >
                    <IconExternal size={11} />
                    打开系统终端
                  </button>
                  <button
                    type="button"
                    className="term-head-btn"
                    onClick={onClearTerminal}
                  >
                    清屏
                  </button>
                </div>
              </div>

              <div className="term-console-body" ref={termScrollRef}>
                {termEntries.length === 0 ? (
                  <div className="term-empty">
                    <div className="term-empty-title">
                      {cabin.running
                        ? `已通过 SSH 复用通道连接 ${sshUser}@${cabin.name}（支持 cd 路径记忆、↑↓ 历史、Ctrl+L 清屏）`
                        : "请先启动计算舱后再执行命令。"}
                    </div>
                    {cabin.running && (
                      <div className="term-quick-row">
                        {QUICK_COMMANDS.map((q) => (
                          <button
                            key={q.label}
                            type="button"
                            className="term-quick-chip"
                            disabled={isBusy}
                            onClick={() => submitCommand(q.cmd)}
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  termEntries.map((item) => {
                    const combinedOutput = [item.output.stdout, item.output.stderr]
                      .filter(Boolean)
                      .join("\n")
                      .trim();
                    return (
                      <div className="term-entry" key={item.id}>
                        <div className="term-cmd-line">
                          <span className="term-entry-cwd">{item.cwd}</span>
                          <span className="term-prompt-sym">%</span>
                          <span className="term-cmd-text">{item.command}</span>
                          <span className="term-entry-meta">
                            {item.output.duration_ms != null && (
                              <span className="term-dur">{item.output.duration_ms}ms</span>
                            )}
                            <span
                              className={`term-exit-badge ${
                                item.output.exit_code === 0 ? "ok" : "err"
                              }`}
                            >
                              {item.output.exit_code === 0
                                ? "0"
                                : `exit ${item.output.exit_code}`}
                            </span>
                            {combinedOutput && onCopyText && (
                              <button
                                type="button"
                                className="term-copy-btn"
                                title="复制本次输出"
                                onClick={() => onCopyText(combinedOutput, "已复制终端输出")}
                              >
                                <IconCopy size={11} />
                              </button>
                            )}
                          </span>
                        </div>
                        {item.output.stdout.trim() && (
                          <pre className="term-stdout">{item.output.stdout.trimEnd()}</pre>
                        )}
                        {item.output.stderr.trim() && (
                          <pre className="term-stderr">{item.output.stderr.trimEnd()}</pre>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="term-input-row">
                <span className="term-input-prompt">
                  <span className="term-input-cwd">{termCwd}</span>
                  <span className="term-prompt-sym">%</span>
                </span>
                <input
                  className="term-input"
                  placeholder={
                    cabin.running
                      ? "输入命令（支持 cd ~/...、↑↓ 历史、Ctrl+L 清屏）"
                      : "计算舱未运行"
                  }
                  value={termCmd}
                  disabled={!cabin.running || isBusy}
                  onChange={(e) => setTermCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      submitCommand(termCmd);
                    } else if (e.key === "l" && e.ctrlKey) {
                      e.preventDefault();
                      onClearTerminal();
                    } else if (e.key === "ArrowUp" && termEntries.length > 0) {
                      e.preventDefault();
                      const nextIdx =
                        termHistoryIdx < 0
                          ? termEntries.length - 1
                          : Math.max(0, termHistoryIdx - 1);
                      setTermHistoryIdx(nextIdx);
                      setTermCmd(termEntries[nextIdx].command);
                    } else if (e.key === "ArrowDown" && termHistoryIdx >= 0) {
                      e.preventDefault();
                      const nextIdx = termHistoryIdx + 1;
                      if (nextIdx >= termEntries.length) {
                        setTermHistoryIdx(-1);
                        setTermCmd("");
                      } else {
                        setTermHistoryIdx(nextIdx);
                        setTermCmd(termEntries[nextIdx].command);
                      }
                    }
                  }}
                />
                <button
                  type="button"
                  className="term-run-btn"
                  disabled={!cabin.running || !termCmd.trim() || isBusy}
                  onClick={() => submitCommand(termCmd)}
                >
                  {busyKey === `exec-${cabin.name}` ? "执行中…" : "↵ 执行"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
