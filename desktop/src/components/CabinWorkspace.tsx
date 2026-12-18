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
  InboxItem,
  CabinStatus,
  LaunchMode,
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
  eventsFailed?: boolean;
  inbox?: InboxItem[] | null;
  termCwd: string;
  termEntries: TerminalEntry[];
  pinHudForPreview?: boolean;
  onTabChange: (tab: InspectorTab) => void;
  onDismissBanner: () => void;
  onStart: (mode: LaunchMode) => void;
  onSaveMode: (mode: LaunchMode) => void;
  onRestart: (mode: LaunchMode) => void;
  onFocusNative: () => void;
  onStop: () => void;
  onToggleLiveTile: () => void;
  onLiveDisconnect?: () => void;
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
  onVerifyLogin: () => Promise<string>;
  onReadPublicKey: () => Promise<string>;
  onReadPassword: () => Promise<string | undefined>;
  onCopyPassword: () => void;
  onCopyText?: (text: string, label: string) => void;
}

function LoginAccess({ cabin, onVerifyLogin, onReadPublicKey, onCopyText }: Pick<CabinWorkspaceProps, 'cabin' | 'onVerifyLogin' | 'onReadPublicKey' | 'onCopyText'>) {
  const [pending, setPending] = useState(false);
  const [check, setCheck] = useState<{ok: boolean; message: string}>();
  const [publicKey, setPublicKey] = useState('');
  async function run(action: 'verify' | 'key') {
    setPending(true);
    setCheck(undefined);
    setPublicKey('');
    try {
      if (action === 'key') setPublicKey(await onReadPublicKey());
      else setCheck({ok: true, message: `已通过新连接执行 id -un，返回账号 ${await onVerifyLogin()}。`});
    } catch (e) {
      setCheck({ok: false, message: String(e)});
    } finally {
      setPending(false);
    }
  }
  return <div className="group-row login-access">
    <div className="group-row-label">命令行登录 · {cabin.ssh_user}
      <span className="group-row-hint" role="status" data-failed={check?.ok === false}>
        {pending ? '正在检查…' : check?.message ?? (cabin.running ? '用新连接核对舱内账号，不会更改登录权限。' : '启动后可验证登录。创建密钥不代表已获授权。')}
      </span>
    </div>
    <div className="group-row-value">
      <button className="btn btn-sm" disabled={pending} onClick={() => publicKey ? setPublicKey('') : void run('key')}>{publicKey ? '收起公钥' : '查看登录公钥'}</button>
      {cabin.running && <button className="btn btn-sm" disabled={pending} onClick={() => void run('verify')}>验证登录</button>}
    </div>
    {publicKey && <div className="login-guide">
      <div>需要授权时，在可信的计算舱窗口中打开「系统设置 → 通用 → 共享 → 远程登录」，允许账号 {cabin.ssh_user} 登录。</div>
      <div>用该账号将下面整行公钥追加到舱内 ~/.ssh/authorized_keys，保留已有内容。不要传输私钥。完成后点「验证登录」。</div>
      <code>{publicKey}</code>
      <button className="btn btn-sm" onClick={() => onCopyText?.(publicKey, '已复制登录公钥')}>复制公钥</button>
    </div>}
  </div>;
}

const activityLabels: Record<string, string> = {
  start: '启动计算舱', stop: '停止计算舱', create: '新建计算舱', delete: '删除计算舱',
  exec: '执行命令', dispatch: '执行任务', screenshot: '截取画面', screen: '截取画面',
  pull: '取回文件', push: '发送文件', open: '接管桌面', snapshot: '创建快照', rollback: '恢复快照',
  net_sync: '重新连接网络', network_auto_heal: '自动修复网络', status: '查询状态',
};

function inboxSize(bytes: number | null) {
  if (bytes === null) return '文件夹';
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
}

function nextMode(cabin: CabinStatus): LaunchMode {
  const saved = cabin.desktop_mode ?? {
    native: cabin.running_mode?.native ?? true, isolate_audio: true, isolate_clipboard: true,
  };
  return cabin.window_runtime ? { ...saved, native: false } : saved;
}

export function LaunchSheet({ cabin, onStart, onClose }: Pick<CabinWorkspaceProps, "cabin" | "onStart"> & { onClose: () => void }) {
  const saved = nextMode(cabin);
  const [native, setNative] = useState(saved.native);
  const [audio, setAudio] = useState(!saved.isolate_audio);
  const [clipboard, setClipboard] = useState(!saved.isolate_clipboard);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="启动选项" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">启动 {cabin.name}</div>
          <div className="modal-sub">下次从这里启动时会记住你的选择。自动任务仍使用各自的启动设置。</div>
        </div>
        <div className="modal-body">
          <label className="check-line"><input type="radio" name="launch-mode" checked={native} onChange={() => setNative(true)} />打开窗口，手动操作</label>
          <label className="check-line"><input type="radio" name="launch-mode" checked={!native} onChange={() => setNative(false)} />后台运行，不打开窗口</label>
          <label className="check-line"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />共享音频 · 使用这台 Mac 的扬声器和麦克风</label>
          <label className="check-line"><input type="checkbox" checked={clipboard} onChange={(e) => setClipboard(e.target.checked)} />共享剪贴板 · 双向同步，可能包含敏感内容</label>
          <div className="modal-sub">未勾选的项目保持隔离。共享剪贴板需要舱内安装同步工具。</div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => {
            onClose();
            onStart({ native, isolate_audio: !audio, isolate_clipboard: !clipboard });
          }}>{native ? "启动并接管" : "后台启动"}</button>
        </div>
      </div>
    </div>
  );
}

const QUICK_COMMANDS = [
  { label: "ls -la", cmd: "ls -la" },
  { label: "df -h", cmd: "df -h /" },
  { label: "sw_vers", cmd: "sw_vers" },
  { label: "测外网", cmd: "(curl -sI --suppress-connect-headers --max-time 3 https://www.google.com || curl -sI --suppress-connect-headers --max-time 3 https://github.com) | head -n 2" },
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
  eventsFailed,
  inbox,
  termCwd,
  termEntries,
  pinHudForPreview = false,
  onTabChange,
  onDismissBanner,
  onStart,
  onSaveMode,
  onRestart,
  onFocusNative,
  onStop,
  onToggleLiveTile,
  onLiveDisconnect,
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
  onVerifyLogin,
  onReadPublicKey,
  onReadPassword,
  onCopyPassword,
  onCopyText,
}: CabinWorkspaceProps) {
  const [snapTag, setSnapTag] = useState("");
  const [snapNote, setSnapNote] = useState("");
  const [termCmd, setTermCmd] = useState("");
  const [termHistoryIdx, setTermHistoryIdx] = useState(-1);
  const [password, setPassword] = useState<string>();
  const showVncPassword = password !== undefined;
  useEffect(() => {
    setPassword(undefined);
  }, [cabin.name, cabin.instance_key, cabin.running_pid, cabin.running, cabin.ip, cabin.ssh_user, tab]);
  useEffect(() => {
    if (!showVncPassword) return;
    const hide = () => setPassword(undefined);
    const timer = window.setTimeout(hide, 30000);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [showVncPassword]);
  const [launchFor, setLaunchFor] = useState<string | null>(null);
  const mode = cabin.running ? cabin.running_mode : null;
  const saved = nextMode(cabin);
  const start = () => cabin.window_runtime ? onStart(saved) : setLaunchFor(cabin.name);
  const changes = ([
    ['native', '打开窗口', '开启后可直接接管，关闭后在后台运行。'],
    ['isolate_audio', '共享声音', '同时使用这台 Mac 的扬声器和麦克风。'],
    ['isolate_clipboard', '共享剪贴板', '双向同步可能覆盖或泄露敏感内容，需舱内同步工具。'],
  ] as const).filter(([key]) => key !== 'native' || !cabin.window_runtime);
  const pending = mode && changes.some(([key]) => saved[key] !== mode[key]);
  const canRestart = cabin.running_pid && cabin.desktop_mode;
  const native = cabin.detachable || mode?.native === true;
  const openDesktop = native ? onFocusNative : onOpenSystemScreenSharing;
  const openTitle = native ? "回到计算舱，接管桌面" : "通过屏幕共享操作计算舱";
  const openLabel = native ? "接管" : "屏幕共享";
  const termScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTermHistoryIdx(-1);
    setLaunchFor(null);
  }, [cabin.name, cabin.running]);

  useEffect(() => {
    if (termScrollRef.current) {
      termScrollRef.current.scrollTop = termScrollRef.current.scrollHeight;
    }
  }, [termEntries.length, tab]);

  const isBusy = busyKey !== null;
  const reconnect = networkState?.mode === "tunnel_missing";
  const identityBlocked = networkState?.mode === "identity";
  const isNetDegraded = cabin.running && networkState && (identityBlocked || reconnect || networkState.mode === "degraded");
  const networkAction = busyKey === `net-${cabin.name}` ? "正在检查…" : reconnect ? "重新连接" : "重新检查";
  const scenario = getScenarioDisplay(cabin.blueprint);
  const diskText = formatDiskUsage(cabin.disk_size_gb, cabin.disk_quota_gb);
  const sshUser = cabin.ssh_user || "admin";
  const hasMedia = cabin.running && !!(liveTile || thumbUrl);
  const recent = events.filter(ev => ev.cabin === cabin.name).slice(0, 3);

  const submitCommand = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd || !cabin.running || isBusy) return;
    setTermCmd("");
    setTermHistoryIdx(-1);
    onExecCommand(cmd);
  };

  return (
    <>
      {launchFor === cabin.name && !cabin.running && (
        <LaunchSheet key={cabin.instance_key} cabin={cabin} onClose={() => setLaunchFor(null)} onStart={onStart} />
      )}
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
                onClick={openDesktop}
                title={openTitle}
              >
                <IconExternal size={13} />
                {busyKey === `desktop-${cabin.name}` ? "打开中…" : openLabel}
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
              disabled={isBusy || (activeCount >= maxActive && !runningOtherName)}
              onClick={start}
            >
              <IconPlay size={12} />
              {busyKey === `start-${cabin.name}`
                ? "启动中…"
                : activeCount >= maxActive && runningOtherName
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
                <div className="net-alert-title">{identityBlocked ? "已阻止新的 SSH 连接" : reconnect ? "舱内代理暂不可达" : "暂未确认外网可用"}</div>
                <div className="net-alert-desc">{identityBlocked
                  ? "请通过可信的计算舱窗口核对主机密钥。重新检查不会替换已保存的密钥。"
                  : networkState.summary}</div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busyKey === `net-${cabin.name}`}
              onClick={onHealNetwork}
            >
              <IconGlobe size={12} />
              {networkAction}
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
          <div className={`hero-viewport${hasMedia ? '' : ' compact'}`}>
            {cabin.running ? (
              liveTile ? (
                <div className="hero-media-layer">
                  <LiveDesktop
                    session={liveTile}
                    onStatusChange={status => { if (status === 'disconnected') onLiveDisconnect?.(); }}
                    className="hero-live"
                    onDoubleClick={openDesktop}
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
                    onClick={openDesktop}
                    title={openTitle}
                  />
                </div>
              ) : (
                <div className="viewport-standby">
                  <div className="standby-title">{cabin.ip || '计算舱正在运行'}</div>
                  <div className="standby-sub">
                    {cabin.detachable ? "随时点「接管」操作桌面。关闭窗口后，任务继续运行。"
                      : native ? "点「接管」即可操作桌面。离开时请最小化，关闭窗口会停止此舱。"
                      : cabin.window_runtime ? "本次可用「屏幕共享」。下次启动后可随时接管，无需重启。"
                      : "可用「屏幕共享」操作桌面。下次启动时选「打开窗口」即可接管。"}
                    {cabin.preview_isolated && <details><summary>旧截图不可用 · 如何升级 CLI？</summary>为避免显示其他实例的画面，仅显示新版截图。请同步更新桌面端和 CLI，再重启 MCP 连接。也可直接点「截图一次」。</details>}
                  </div>
                </div>
              )
            ) : (
              <div className="viewport-standby">
                <div className="standby-title">计算舱已停止</div>
                <div className="standby-sub">
                  {activeCount >= maxActive
                    ? runningOtherName ? `运行配额已满（${runningOtherName} 运行中）。切换前需确认停止旧舱。`
                      : "运行配额已满。请先保存工作，再单独停止不需要的虚拟机。"
                    : cabin.window_runtime ? "启动后在后台运行，需要操作桌面时点「接管」。" : "启动时可以选择手动操作或后台运行。"}
                </div>
              </div>
            )}

            {cabin.running && (
              <div
                className={`viewport-hud ${liveTile || !thumbUrl || pinHudForPreview ? "pinned" : ""}`}
              >
                {hasMedia && <div className="hud-pill">
                  <span className="dot running" />
                  <span>{liveTile ? "实时画面" : thumbUrl ? "上次截图" : "运行中"}</span>
                  {cabin.ip && (
                    <>
                      <span>·</span>
                      <span className="mono">{cabin.ip}</span>
                    </>
                  )}
                </div>}
                <div className="hud-actions">
                  <button
                    type="button"
                    className={`hud-btn ${liveTile ? "active" : ""}`}
                    onClick={onToggleLiveTile}
                    disabled={!liveTile && (isBusy || !cabin.ip)}
                    title={liveTile ? "断开画面，计算舱继续运行" : "只读查看，需舱内已开启屏幕共享。离开工作台会断开画面。"}
                  >
                    <IconEye size={12} />
                    {liveTile ? "退出实时画面" : busyKey === `tile-${cabin.name}` ? "正在连接…" : "实时画面"}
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
                  {hasMedia && <button
                    type="button"
                    className="hud-btn primary"
                    onClick={openDesktop}
                    title={openTitle}
                    disabled={isBusy}
                  >
                    <IconExternal size={12} />
                    {openLabel}
                  </button>}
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
              <div className="workspace-digest">
                <section className="group-card">
                  <div className="section-inline-head">
                    <span className="section-title">最近活动</span>
                    <button className="btn btn-sm" onClick={() => onTabChange('activity')}>查看日志</button>
                  </div>
                  {recent.length ? recent.map((ev, i) => (
                    <div className="digest-item" key={i}>
                      <span>{activityLabels[ev.action.replace(/^cabin_/, '')] ?? '其他操作'}{!ev.ok && <strong> · 调用失败</strong>}</span>
                      <span>{callerLabel(ev.caller)} · {formatTime(ev.ts)}</span>
                    </div>
                  )) : <div className="digest-empty">{eventsFailed ? '暂时无法读取活动，请到日志页刷新。' : '暂无这台计算舱的活动记录。'}</div>}
                </section>
                <section className="group-card">
                  <div className="section-inline-head">
                    <span className="section-title">收件箱 · 最近修改</span>
                    <button className="btn btn-sm" onClick={onOpenArtifacts}>在访达中查看</button>
                  </div>
                  {inbox?.length ? inbox.map((item, i) => (
                    <div className="digest-item" key={i}>
                      <bdi>{item.name}</bdi>
                      <span>{inboxSize(item.size)} · {formatTime(item.modified)}</span>
                    </div>
                  )) : <div className="digest-empty">{inbox === null ? '暂时无法读取收件箱。' : inbox ? '暂无文件。舱内放入共享收件箱的内容会显示在这里。' : '正在读取收件箱…'}</div>}
                </section>
              </div>
              <section className="group-card sharing-settings" aria-label="下次启动设置">
                <div className="group-row">
                  <span className="group-row-label">下次从这里启动
                    <span className="group-row-hint">
                      {!cabin.running ? '更改自动保存，不影响自动任务的启动设置。' : !mode ? '未能确认运行参数。更改只在下次启动时生效。' : pending ? (canRestart ? '设置已保存，当前运行不变。可稍后重启再生效。' : '下次启动设置与当前不同。更改开关不会打断任务。') : '更改自动保存，重启计算舱后生效。'}
                    </span>
                  </span>
                  {pending && <span className="group-row-value">
                    {canRestart && <button className="btn btn-sm" disabled={isBusy} onClick={() => onRestart(saved)}>重启并应用</button>}
                    <button className="btn btn-sm" disabled={isBusy} onClick={() => onSaveMode(mode)}>{cabin.desktop_mode ? '恢复当前设置' : '记住当前设置'}</button>
                  </span>}
                </div>
                {changes.map(([key, label, hint]) => {
                  const checked = key === 'native' ? saved.native : !saved[key];
                  const current = mode && (key === 'native' ? mode.native : !mode[key]);
                  return <div key={key} className="group-row">
                    <span className="group-row-label">{label}<span className="group-row-hint" id={`hint-${key}`}>{hint}</span></span>
                    <span className="group-row-value">
                      {mode && current !== checked && <span className="status-tag warn">当前{current ? '开启' : '关闭'}</span>}
                      <button type="button" role="switch" className="sharing-toggle" aria-label={label} aria-describedby={`hint-${key}`} aria-checked={checked} disabled={isBusy} onClick={() => onSaveMode({ ...saved, [key]: !saved[key] })} />
                    </span>
                  </div>;
                })}
              </section>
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
                    <span className="mono">{cabin.ip || (cabin.running ? "等待分配地址" : "未运行")}</span>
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
                            {networkAction}
                          </button>
                        )}
                      </>
                    )}
                  </span>
                </div>
                <LoginAccess key={JSON.stringify([cabin.name, cabin.instance_key, cabin.running, cabin.running_pid, cabin.ip, cabin.ssh_user])}
                  cabin={cabin} onVerifyLogin={onVerifyLogin} onReadPublicKey={onReadPublicKey} onCopyText={onCopyText} />
                <div className="group-row">
                  <span className="group-row-label">
                    屏幕共享账号与密码
                    <span className="group-row-hint">
                      {native ? "点「接管」无需输入此密码。" : "仅在屏幕共享提示登录时使用，连接类型选「标准」。"}
                      {cabin.vnc_url && ` ${cabin.vnc_url}`}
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
                        {password ?? "••••••"}
                      </span>
                      <button
                        type="button"
                        className="cred-icon-btn"
                        onClick={async () => {
                          if (showVncPassword) return setPassword(undefined);
                          const value = await onReadPassword();
                          if (value !== undefined) setPassword(value);
                        }}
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
                    <button type="button" className="btn btn-sm" onClick={onCopyPassword}>
                      <IconCopy size={11} />
                      复制密码
                    </button>
                    {cabin.running && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={onOpenSystemScreenSharing}
                      >
                        <IconExternal size={11} />
                        屏幕共享
                      </button>
                    )}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">
                    {cabin.running ? "当前运行设置" : "自动任务启动设置"}
                  </span>
                  <span className="group-row-value">
                    {cabin.running && !mode ? "未能确认运行参数" : <>
                      {cabin.detachable ? "随时接管" : native ? "窗口运行" : "后台运行"} · {(mode ?? cabin).isolate_audio ? "音频隔离" : "共享音频（输入和输出）"} ·{" "}
                      {(mode ?? cabin).isolate_clipboard ? (native ? "剪贴板隔离" : "后台剪贴板隔离") : "共享剪贴板"}
                    </>}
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
                  key={cabin.instance_key}
                  native={native}
                  detachable={cabin.detachable}
                  windowRuntime={cabin.window_runtime}
                  isolateClipboard={mode?.isolate_clipboard}
                  running={cabin.running}
                  sshUser={sshUser}
                  onCopyPassword={onCopyPassword}
                  onOpenSystemScreenSharing={onOpenSystemScreenSharing}
                  onOpenArtifacts={onOpenArtifacts}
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
                  {eventsFailed ? '暂时无法读取活动记录，请刷新重试。' : '暂无活动记录——通过 MCP、CLI 或本窗口操作该计算舱后会自动记录在此。'}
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
              <p className="group-row-hint" style={{ color: "var(--ink-secondary)" }}>
                运行中创建快照会短暂停机，再尝试重启。请先保存工作，等任务结束。创建成功后会替换同名快照。
              </p>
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
                    暂无快照。可以在升级系统或做重要改动前创建快照。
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
