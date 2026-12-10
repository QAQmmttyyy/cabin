import { useEffect, useRef, useState } from "react";
import {
  IconActivity,
  IconCamera,
  IconClock,
  IconDisplay,
  IconExpand,
  IconExternal,
  IconEye,
  IconFolder,
  IconGlobe,
  IconPlay,
  IconRefresh,
  IconShield,
  IconStop,
  IconTerminal,
  IconTrash,
} from "../Icons";
import { LiveDesktop } from "../LiveDesktop";
import type {
  CabinEvent,
  CabinStatus,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  NetworkState,
} from "../types";
import { callerLabel, formatTime, validateCabinName } from "../utils";

export type InspectorTab = "overview" | "activity" | "snapshots" | "health" | "terminal";

export interface TerminalEntry {
  id: number;
  command: string;
  output: ExecOutput;
}

export interface CabinWorkspaceProps {
  cabin: CabinStatus;
  tab: InspectorTab;
  busyKey: string | null;
  banner: { kind: "ok" | "err"; text: string } | null;
  activeCount: number;
  maxActive: number;
  runningOtherName?: string | null;
  thumbUrl?: string;
  liveSession?: EmbeddedVncSession;
  networkState?: NetworkState;
  guestHealth?: GuestHealth;
  events: CabinEvent[];
  termEntries: TerminalEntry[];
  pinHudForPreview?: boolean;
  onTabChange: (tab: InspectorTab) => void;
  onDismissBanner: () => void;
  onStart: () => void;
  onStop: () => void;
  onOpenTakeover: () => void;
  onToggleLiveTile: () => void;
  onCaptureThumb: () => void;
  onOpenSystemScreenSharing: () => void;
  onOpenArtifacts: () => void;
  onDelete: () => void;
  onHealNetwork: () => void;
  onRefreshEvents: () => void;
  onCreateSnapshot: (tag: string, note: string) => void;
  onRollbackSnapshot: (tag: string) => void;
  onProbeHealth: () => void;
  onExecCommand: (command: string) => void;
  onClearTerminal: () => void;
}

export function CabinWorkspace({
  cabin,
  tab,
  busyKey,
  banner,
  activeCount,
  maxActive,
  runningOtherName,
  thumbUrl,
  liveSession,
  networkState,
  guestHealth,
  events,
  termEntries,
  pinHudForPreview = false,
  onTabChange,
  onDismissBanner,
  onStart,
  onStop,
  onOpenTakeover,
  onToggleLiveTile,
  onCaptureThumb,
  onOpenSystemScreenSharing,
  onOpenArtifacts,
  onDelete,
  onHealNetwork,
  onRefreshEvents,
  onCreateSnapshot,
  onRollbackSnapshot,
  onProbeHealth,
  onExecCommand,
  onClearTerminal,
}: CabinWorkspaceProps) {
  const [snapTag, setSnapTag] = useState("");
  const [snapNote, setSnapNote] = useState("");
  const [termInput, setTermInput] = useState("");
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histCursor, setHistCursor] = useState(-1);
  const termBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (termBodyRef.current) {
      termBodyRef.current.scrollTop = termBodyRef.current.scrollHeight;
    }
  }, [termEntries]);

  const snapTagError = validateCabinName(snapTag);
  const isNetworkDegraded = Boolean(cabin.running && networkState && !networkState.online);
  const quotaFull = !cabin.running && activeCount >= maxActive;

  function submitTerminal() {
    const cmd = termInput.trim();
    if (!cmd) return;
    setTermInput("");
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 30));
    setHistCursor(-1);
    onExecCommand(cmd);
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-title-wrap">
          <div className="topbar-title-row">
            <h1 className="topbar-title">{cabin.name}</h1>
            <span className={`status-label ${cabin.running ? "ok" : ""}`}>
              <span className={`dot ${cabin.running ? "ok" : "idle"}`} />
              {cabin.running ? "运行中" : "已停止"}
            </span>
          </div>
          <div className="topbar-sub">
            <span>{cabin.blueprint}</span>
            <span>·</span>
            <span>底座 {cabin.base_image}</span>
            {cabin.running && networkState && (
              <>
                <span>·</span>
                <span className={`net-inline ${networkState.online ? "" : "degraded"}`}>
                  {networkState.summary}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="topbar-actions">
          {!cabin.running ? (
            <button
              className="btn btn-primary"
              disabled={busyKey !== null}
              title={
                quotaFull && runningOtherName
                  ? `宿主机配额已满，将自动停止 ${runningOtherName} 再启动此舱`
                  : undefined
              }
              onClick={onStart}
            >
              <IconPlay size={13} />
              {busyKey === `start:${cabin.name}`
                ? "启动中…"
                : quotaFull
                  ? "切换启动"
                  : "启动"}
            </button>
          ) : (
            <>
              <button
                className="btn btn-primary"
                disabled={busyKey !== null}
                onClick={onOpenTakeover}
              >
                <IconExpand size={13} />
                {busyKey === `takeover:${cabin.name}` ? "连接中…" : "接管桌面"}
              </button>
              <button
                className="btn"
                disabled={busyKey !== null}
                onClick={onStop}
              >
                <IconStop size={13} />
                {busyKey === `stop:${cabin.name}` ? "停止中…" : "停止"}
              </button>
            </>
          )}

          <button
            className="btn"
            title="打开宿主机共享收件箱"
            onClick={onOpenArtifacts}
          >
            <IconFolder size={13} />
            收件箱
          </button>
          <button
            className="btn btn-icon-only btn-danger"
            title="删除计算舱"
            disabled={busyKey !== null}
            onClick={onDelete}
          >
            <IconTrash size={13} />
          </button>
        </div>
      </header>

      {/* 外网异常降级提示条（仅在运行中且外网确实断开时出现，正常态零干扰） */}
      {isNetworkDegraded && networkState && (
        <div className="net-alert-strip" role="status">
          <div className="net-alert-left">
            <IconGlobe size={14} />
            <span>
              <strong>外网未连通</strong> — {networkState.summary}
            </span>
          </div>
          <button
            className="btn btn-sm btn-primary"
            disabled={busyKey !== null}
            onClick={onHealNetwork}
          >
            {busyKey === `net:${cabin.name}` ? "重连中…" : "重新连接外网"}
          </button>
        </div>
      )}

      {/* 操作反馈通知条 */}
      {banner && (
        <div className={`toast ${banner.kind === "err" ? "err" : ""}`}>
          <span>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={onDismissBanner}>
            关闭
          </button>
        </div>
      )}

      {/* 100% WebKit 滚动安全的主内容容器 */}
      <div className="main-body">
        <div className="main-body-inner">
          {/* Hero Pure Studio Black Viewport */}
          <section className="hero-viewport">
            {cabin.running && liveSession ? (
              <div
                style={{ width: "100%", height: "100%", cursor: "pointer" }}
                onDoubleClick={onOpenTakeover}
                title="双击进入键鼠接管"
              >
                <LiveDesktop session={liveSession} viewOnly />
              </div>
            ) : thumbUrl ? (
              <img src={thumbUrl} alt={`${cabin.name} 桌面画面`} />
            ) : (
              <div className="viewport-standby">
                <div className="viewport-standby-icon">
                  <IconDisplay size={22} />
                </div>
                <h3>{cabin.running ? "桌面画面待加载" : "计算舱未启动"}</h3>
                <p>
                  {cabin.running
                    ? "可在下方浮层开启实时画面，或点击右上角「接管桌面」。"
                    : quotaFull && runningOtherName
                      ? `当前宿主机活跃配额已满（${runningOtherName} 运行中）。点击「切换启动」将自动暂停旧舱并启动此舱。`
                      : "启动后在后台独立运行，键鼠、音频与剪贴板均与宿主机隔离。"}
                </p>
              </div>
            )}

            {cabin.running && (
              <div
                className={`viewport-hud ${
                  pinHudForPreview || (!thumbUrl && !liveSession) ? "pinned" : ""
                }`}
              >
                <button
                  className={`hud-btn ${liveSession ? "active" : ""}`}
                  disabled={busyKey !== null}
                  onClick={onToggleLiveTile}
                >
                  <IconEye size={13} />
                  {liveSession
                    ? "停止实时"
                    : busyKey === `live:${cabin.name}`
                      ? "连接中…"
                      : "实时画面"}
                </button>
                <button
                  className="hud-btn"
                  disabled={busyKey !== null}
                  onClick={onCaptureThumb}
                >
                  <IconCamera size={13} />
                  刷新抓图
                </button>
                <span className="hud-sep" />
                <button
                  className="hud-btn"
                  disabled={busyKey !== null}
                  onClick={onOpenTakeover}
                >
                  <IconExpand size={13} />
                  全窗接管
                </button>
                <button
                  className="hud-btn"
                  title="使用 macOS 原生屏幕共享打开"
                  disabled={busyKey !== null}
                  onClick={onOpenSystemScreenSharing}
                >
                  <IconExternal size={13} />
                </button>
              </div>
            )}
          </section>

          {/* Underline Tabs */}
          <div className="tab-bar">
            <button
              className={`tab-btn ${tab === "overview" ? "active" : ""}`}
              onClick={() => onTabChange("overview")}
            >
              <IconDisplay size={13} /> 概览
            </button>
            <button
              className={`tab-btn ${tab === "activity" ? "active" : ""}`}
              onClick={() => onTabChange("activity")}
            >
              <IconActivity size={13} /> 活动日志
            </button>
            <button
              className={`tab-btn ${tab === "snapshots" ? "active" : ""}`}
              onClick={() => onTabChange("snapshots")}
            >
              <IconClock size={13} /> 快照 ({cabin.snapshots.length})
            </button>
            <button
              className={`tab-btn ${tab === "health" ? "active" : ""}`}
              onClick={() => onTabChange("health")}
            >
              <IconShield size={13} /> 环境体检
            </button>
            <button
              className={`tab-btn ${tab === "terminal" ? "active" : ""}`}
              onClick={() => onTabChange("terminal")}
            >
              <IconTerminal size={13} /> 终端
            </button>
          </div>

          {/* Tab: Overview */}
          {tab === "overview" && (
            <div className="group-card">
              <div className="group-row">
                <span className="group-row-label">虚拟实例</span>
                <span className="group-row-value mono">{cabin.vm_name}</span>
              </div>
              <div className="group-row">
                <span className="group-row-label">资源配额与磁盘</span>
                <span className="group-row-value">
                  {cabin.cpu} 核 CPU · {(cabin.memory_mb / 1024).toFixed(1)} GB 内存
                  {cabin.size_gb?.trim() ? ` · 磁盘 ${cabin.size_gb} GB` : ""}
                </span>
              </div>
              <div className="group-row">
                <span className="group-row-label">内网地址与外网状态</span>
                <span className="group-row-value">
                  <span className="mono">{cabin.ip ?? "未启动"}</span>
                  {cabin.running && networkState && (
                    <span
                      className={`status-label ${
                        networkState.online ? "ok" : "warn"
                      }`}
                    >
                      <span
                        className={`dot ${networkState.online ? "ok" : "warn"}`}
                      />
                      {networkState.summary}
                    </span>
                  )}
                  {isNetworkDegraded && (
                    <button
                      className="btn btn-sm"
                      disabled={busyKey !== null}
                      onClick={onHealNetwork}
                    >
                      重新连接
                    </button>
                  )}
                </span>
              </div>
              <div className="group-row">
                <span className="group-row-label">硬件隔离策略</span>
                <span className="group-row-value">
                  无窗后台 · {cabin.isolate_audio ? "音频隔离" : "音频共享"} ·{" "}
                  {cabin.isolate_clipboard ? "剪贴板隔离" : "剪贴板共享"}
                </span>
              </div>
              <div className="group-row">
                <div>
                  <div className="group-row-label">宿主机 ↔ 舱内共享收件箱</div>
                  <div className="group-row-sub mono">
                    舱内路径：/Volumes/My Shared Files/inbox
                  </div>
                </div>
                <span className="group-row-value">
                  <span className="mono" style={{ fontSize: 12 }}>
                    {cabin.artifacts_dir}
                  </span>
                  <button className="btn btn-sm" onClick={onOpenArtifacts}>
                    在访达中显示
                  </button>
                </span>
              </div>
            </div>
          )}

          {/* Tab: Activity */}
          {tab === "activity" && (
            <div>
              <div className="section-heading">
                <h3>通信与操作审计流</h3>
                <button className="btn btn-sm" onClick={onRefreshEvents}>
                  <IconRefresh size={12} /> 刷新
                </button>
              </div>
              <div className="group-card">
                {events.length === 0 ? (
                  <div className="group-row">
                    <span className="group-row-label">
                      暂无记录。外部 Agent 通过 MCP 或命令行操作该计算舱时，通信记录会实时显示在此处。
                    </span>
                  </div>
                ) : (
                  events.map((ev, i) => (
                    <div key={`${ev.ts}-${i}`} className="group-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span
                            className={`caller-tag ${ev.caller === "mcp" ? "mcp" : ""}`}
                          >
                            {callerLabel(ev.caller)}
                          </span>
                          <span className="mono" style={{ fontSize: 12 }}>
                            {ev.action}
                          </span>
                          <span className={`dot ${ev.ok ? "ok" : "err"}`} />
                        </div>
                        <div className="group-row-sub mono">{ev.summary}</div>
                      </div>
                      <div
                        className="group-row-value mono"
                        style={{
                          fontSize: 11.5,
                          color: "var(--ink-tertiary)",
                          flexDirection: "column",
                          alignItems: "flex-end",
                          gap: 1,
                        }}
                      >
                        <span>{formatTime(ev.ts)}</span>
                        <span>{ev.duration_ms} ms</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Tab: Snapshots */}
          {tab === "snapshots" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="inline-toolbar">
                <input
                  className="input"
                  style={{ width: 180 }}
                  placeholder="快照名称，如 clean-base"
                  value={snapTag}
                  onChange={(e) => setSnapTag(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="备注（可选）"
                  value={snapNote}
                  onChange={(e) => setSnapNote(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  disabled={busyKey !== null || !snapTag.trim() || Boolean(snapTagError)}
                  onClick={() => {
                    onCreateSnapshot(snapTag.trim(), snapNote.trim());
                    setSnapTag("");
                    setSnapNote("");
                  }}
                >
                  {busyKey === `snap:${cabin.name}` ? "创建中…" : "创建快照"}
                </button>
              </div>
              {snapTagError && <span className="field-error">{snapTagError}</span>}

              <div className="group-card">
                {cabin.snapshots.length === 0 ? (
                  <div className="group-row">
                    <span className="group-row-label">
                      尚无快照。借助 APFS 写时复制，创建与回滚均在秒级完成且几乎不占额外磁盘。
                    </span>
                  </div>
                ) : (
                  cabin.snapshots.map((s) => (
                    <div key={s.tag} className="group-row">
                      <div>
                        <div style={{ fontWeight: 560 }}>{s.tag}</div>
                        <div className="group-row-sub">
                          {formatTime(s.created_at)}
                          {s.note ? ` · ${s.note}` : ""}
                        </div>
                      </div>
                      <button
                        className="btn btn-sm"
                        disabled={busyKey !== null}
                        onClick={() => onRollbackSnapshot(s.tag)}
                      >
                        回滚到此状态
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Tab: Guest Health */}
          {tab === "health" && (
            <div>
              <div className="section-heading">
                <h3>
                  舱内运行环境
                  {guestHealth ? ` · macOS ${guestHealth.macos_version}` : ""}
                </h3>
                <button
                  className="btn btn-sm"
                  disabled={!cabin.running || busyKey !== null}
                  onClick={onProbeHealth}
                >
                  <IconRefresh size={12} />
                  {busyKey === `health:${cabin.name}` ? "检测中…" : "重新检测"}
                </button>
              </div>
              <div className="group-card">
                {!cabin.running ? (
                  <div className="group-row">
                    <span className="group-row-label">
                      请先启动计算舱后再检测舱内依赖环境。
                    </span>
                  </div>
                ) : !guestHealth ? (
                  <div className="group-row">
                    <span className="group-row-label">正在检测舱内环境…</span>
                  </div>
                ) : (
                  guestHealth.checks.map((ck) => (
                    <div key={ck.id} className="group-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 520 }}>{ck.label}</div>
                        {ck.hint && <div className="group-row-sub mono">{ck.hint}</div>}
                      </div>
                      <span
                        className={`status-label ${
                          ck.status === "ok"
                            ? "ok"
                            : ck.status === "error"
                              ? "err"
                              : "warn"
                        }`}
                      >
                        <span
                          className={`dot ${
                            ck.status === "ok"
                              ? "ok"
                              : ck.status === "error"
                                ? "err"
                                : "warn"
                          }`}
                        />
                        {ck.detail}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Tab: Integrated Frameless Dark Terminal */}
          {tab === "terminal" && (
            <div className="terminal-console">
              <div className="terminal-header">
                <span className="mono">
                  admin@{cabin.ip ?? "offline"} · SSH 复用通道
                </span>
                {termEntries.length > 0 && (
                  <button
                    className="terminal-clear-btn"
                    onClick={onClearTerminal}
                  >
                    清屏
                  </button>
                )}
              </div>

              <div className="terminal-body" ref={termBodyRef}>
                {termEntries.length === 0 ? (
                  <div className="term-placeholder">
                    {cabin.running
                      ? "输入 Shell 命令并按回车执行，所有输出仅发生在隔离计算舱内。"
                      : "计算舱尚未启动。启动后即可直接通过复用通道执行命令。"}
                  </div>
                ) : (
                  termEntries.map((entry) => (
                    <div key={entry.id} className="term-entry">
                      <div className="term-cmd-line">
                        <span>
                          <span className="term-prompt-sym">$</span>
                          {entry.command}
                        </span>
                        <span
                          className={`term-exit ${
                            entry.output.exit_code !== 0 ? "err" : ""
                          }`}
                        >
                          exit {entry.output.exit_code}
                        </span>
                      </div>
                      {entry.output.stdout && (
                        <pre className="term-output">{entry.output.stdout}</pre>
                      )}
                      {entry.output.stderr && (
                        <pre className="term-output stderr">
                          {entry.output.stderr}
                        </pre>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="terminal-input-bar">
                <span className="term-prompt-sym mono">$</span>
                <input
                  className="terminal-input"
                  placeholder={
                    cabin.running
                      ? "例如 sw_vers、curl -I https://www.google.com、ls -la ~"
                      : "请先启动计算舱"
                  }
                  disabled={!cabin.running || busyKey !== null}
                  value={termInput}
                  onChange={(e) => setTermInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && termInput.trim()) {
                      submitTerminal();
                    } else if (e.key === "ArrowUp" && cmdHistory.length > 0) {
                      e.preventDefault();
                      const next = Math.min(histCursor + 1, cmdHistory.length - 1);
                      setHistCursor(next);
                      setTermInput(cmdHistory[next]);
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      const next = histCursor - 1;
                      setHistCursor(next);
                      setTermInput(next >= 0 ? cmdHistory[next] : "");
                    }
                  }}
                />
                <button
                  className="terminal-run-hint"
                  disabled={!cabin.running || busyKey !== null || !termInput.trim()}
                  onClick={submitTerminal}
                >
                  {busyKey === `exec:${cabin.name}` ? "运行中" : "⏎ 执行"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
