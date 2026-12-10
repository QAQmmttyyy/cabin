import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import cabinIconUrl from "./cabin-icon.png";
import { LiveDesktop } from "./LiveDesktop";
import {
  IconCamera,
  IconClock,
  IconCopy,
  IconDisplay,
  IconExpand,
  IconExternal,
  IconEye,
  IconFolder,
  IconGlobe,
  IconPlay,
  IconPlug,
  IconPlus,
  IconRefresh,
  IconShield,
  IconStop,
  IconTerminal,
  IconTrash,
} from "./Icons";
import type {
  CabinStatus,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  OverviewPayload,
} from "./types";

const MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      cabin: {
        command: "cabin",
        args: ["mcp"],
      },
    },
  },
  null,
  2
);

type NavSelection =
  | { kind: "cabin"; name: string }
  | { kind: "doctor" }
  | { kind: "mcp" };

type InspectorTab = "overview" | "snapshots" | "health" | "exec";
type NoticeState = { kind: "ok" | "error"; text: string } | null;

export function App() {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState>(null);

  const [selection, setSelection] = useState<NavSelection>({ kind: "doctor" });
  const [tab, setTab] = useState<InspectorTab>("overview");
  const [showCreate, setShowCreate] = useState(false);

  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [liveTiles, setLiveTiles] = useState<Record<string, EmbeddedVncSession>>({});
  const [takeover, setTakeover] = useState<{
    cabin: CabinStatus;
    session: EmbeddedVncSession;
    viewOnly: boolean;
    connStatus: "connecting" | "connected" | "disconnected";
  } | null>(null);

  const [guestHealth, setGuestHealth] = useState<Record<string, GuestHealth>>({});
  const [snapInput, setSnapInput] = useState<Record<string, string>>({});
  const [execInput, setExecInput] = useState<Record<string, string>>({});
  const [execOutput, setExecOutput] = useState<Record<string, ExecOutput>>({});

  // 新建表单状态
  const [newName, setNewName] = useState("");
  const [newBlueprint, setNewBlueprint] = useState("macos-gui-audio");
  const [newBase, setNewBase] = useState("");
  const [newCpu, setNewCpu] = useState(2);
  const [newMemory, setNewMemory] = useState(4096);
  const [isolateAudio, setIsolateAudio] = useState(true);
  const [isolateClipboard, setIsolateClipboard] = useState(true);

  const flash = useCallback((kind: "ok" | "error", text: string) => {
    setNotice({ kind, text });
  }, []);

  const refresh = useCallback(
    async (quiet = false, selectCabinName?: string) => {
      if (!quiet) setLoading(true);
      try {
        const data = await invoke<OverviewPayload>("get_overview");
        setOverview(data);

        setSelection((prev) => {
          if (selectCabinName) {
            return { kind: "cabin", name: selectCabinName };
          }
          if (prev.kind === "cabin") {
            const exists = data.cabins.some((c) => c.name === prev.name);
            if (exists) return prev;
          }
          if (prev.kind === "mcp") return prev;
          // 首次打开时若有已创建的计算舱，默认直接聚焦第一个（优先运行中的舱）
          if (data.cabins.length > 0 && prev.kind !== "doctor") {
            const preferred = data.cabins.find((c) => c.running) ?? data.cabins[0];
            return { kind: "cabin", name: preferred.name };
          }
          if (data.cabins.length > 0 && !quiet) {
            const preferred = data.cabins.find((c) => c.running) ?? data.cabins[0];
            return { kind: "cabin", name: preferred.name };
          }
          return prev;
        });

        await Promise.all(
          data.cabins.map(async (c) => {
            try {
              const url = await invoke<string | null>("read_cached_thumb", {
                name: c.name,
              });
              if (url) {
                setThumbs((prev) => ({ ...prev, [c.name]: url }));
              }
            } catch {
              // 忽略缓存图读取失败
            }
          })
        );
      } catch (e) {
        flash("error", `读取状态失败：${String(e)}`);
      } finally {
        setLoading(false);
      }
    },
    [flash]
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function withBusy<T>(
    key: string,
    fn: () => Promise<T>,
    okMsg?: string
  ): Promise<T | null> {
    setBusyKey(key);
    try {
      const res = await fn();
      if (okMsg) flash("ok", okMsg);
      return res;
    } catch (e) {
      flash("error", String(e));
      return null;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreate() {
    const trimmed = newName.trim();
    if (!trimmed) {
      flash("error", "请输入计算舱名称（如 chatfly-dev）");
      return;
    }
    const created = await withBusy(
      "create",
      () =>
        invoke<CabinStatus>("create_cabin", {
          req: {
            name: trimmed,
            blueprint: newBlueprint,
            base_image: newBase || null,
            cpu: newCpu,
            memory_mb: newMemory,
            project: trimmed,
            isolate_audio: isolateAudio,
            isolate_clipboard: isolateClipboard,
          },
        }),
      `已创建独立计算舱「${trimmed}」`
    );
    if (created) {
      setShowCreate(false);
      setNewName("");
      setTab("overview");
      await refresh(true, created.name);
    }
  }

  async function handleStart(cabin: CabinStatus, autoSwitch: boolean) {
    const res = await withBusy(
      `start:${cabin.name}`,
      () =>
        invoke<CabinStatus>("start_cabin", {
          name: cabin.name,
          autoSwitch,
        }),
      `「${cabin.name}」已在后台静默启动，零鼠键与音频打扰`
    );
    if (res) {
      await refresh(true, cabin.name);
      void handleCaptureThumb(cabin.name, true);
    }
  }

  async function handleStop(cabin: CabinStatus) {
    setLiveTiles((prev) => {
      const next = { ...prev };
      delete next[cabin.name];
      return next;
    });
    if (takeover?.cabin.name === cabin.name) setTakeover(null);
    void invoke("close_embedded_vnc", { name: cabin.name }).catch(() => {});

    const res = await withBusy(
      `stop:${cabin.name}`,
      () => invoke<CabinStatus>("stop_cabin", { name: cabin.name }),
      `「${cabin.name}」已停止，宿主机内存已释放`
    );
    if (res) await refresh(true, cabin.name);
  }

  async function handleOpenEmbedded(cabin: CabinStatus, viewOnly = false) {
    const session = await withBusy(`vnc:${cabin.name}`, () =>
      invoke<EmbeddedVncSession>("open_embedded_vnc", { name: cabin.name })
    );
    if (session) {
      setTakeover({
        cabin,
        session,
        viewOnly,
        connStatus: "connecting",
      });
    }
  }

  async function handleToggleLiveTile(cabin: CabinStatus) {
    if (liveTiles[cabin.name]) {
      setLiveTiles((prev) => {
        const next = { ...prev };
        delete next[cabin.name];
        return next;
      });
      return;
    }
    const session = await withBusy(`live:${cabin.name}`, () =>
      invoke<EmbeddedVncSession>("open_embedded_vnc", { name: cabin.name })
    );
    if (session) {
      setLiveTiles((prev) => ({ ...prev, [cabin.name]: session }));
    }
  }

  async function handleOpenSystemDesktop(cabin: CabinStatus) {
    await withBusy(
      `open:${cabin.name}`,
      () => invoke<string>("open_cabin_desktop", { name: cabin.name }),
      `已通过系统屏幕共享打开「${cabin.name}」`
    );
  }

  async function handleCaptureThumb(name: string, quiet = false) {
    const url = await withBusy(
      `thumb:${name}`,
      () => invoke<string>("capture_cabin_thumb", { name }),
      quiet ? undefined : `已刷新「${name}」桌面静态画面`
    );
    if (url) {
      setThumbs((prev) => ({ ...prev, [name]: url }));
    }
  }

  async function handleProbeHealth(name: string) {
    setTab("health");
    const res = await withBusy(`health:${name}`, () =>
      invoke<GuestHealth>("probe_guest_health", { name })
    );
    if (res) {
      setGuestHealth((prev) => ({ ...prev, [name]: res }));
    }
  }

  async function handleSyncNetwork(name: string) {
    const res = await withBusy(`net:${name}`, () =>
      invoke<{ outer_net_ok: boolean; detail: string }>("sync_cabin_network", {
        name,
      })
    );
    if (res) {
      flash(res.outer_net_ok ? "ok" : "error", res.detail);
      if (tab === "health") {
        void handleProbeHealth(name);
      }
    }
  }

  async function handleSnapshot(name: string) {
    const tag =
      (snapInput[name] || "").trim() || `snap-${Math.floor(Date.now() / 1000)}`;
    const res = await withBusy(
      `snap:${name}`,
      () => invoke("snapshot_cabin", { name, tag, note: null }),
      `已创建 APFS 快照「${tag}」`
    );
    if (res) {
      setSnapInput((prev) => ({ ...prev, [name]: "" }));
      await refresh(true, name);
    }
  }

  async function handleRollback(name: string, tag: string) {
    if (
      !window.confirm(
        `确定将「${name}」秒级回滚到快照「${tag}」？未快照的更改将被还原。`
      )
    ) {
      return;
    }
    const res = await withBusy(
      `rollback:${name}`,
      () => invoke("rollback_cabin", { name, tag }),
      `「${name}」已回滚到「${tag}」`
    );
    if (res) await refresh(true, name);
  }

  async function handleDelete(name: string) {
    if (
      !window.confirm(`确定彻底删除计算舱「${name}」及其全部快照？此操作不可撤销。`)
    ) {
      return;
    }
    const res = await withBusy(
      `delete:${name}`,
      () => invoke("delete_cabin", { name }),
      `已删除「${name}」并回收磁盘`
    );
    if (res !== null) {
      setSelection({ kind: "doctor" });
      await refresh(true);
    }
  }

  async function handleExec(name: string) {
    const command = (execInput[name] || "").trim();
    if (!command) return;
    const res = await withBusy(`exec:${name}`, () =>
      invoke<ExecOutput>("exec_cabin_command", {
        name,
        command,
        forwardAgent: false,
      })
    );
    if (res) {
      setExecOutput((prev) => ({ ...prev, [name]: res }));
    }
  }

  async function handleOpenArtifacts(name: string) {
    await withBusy(`art:${name}`, () =>
      invoke<string>("open_artifacts_folder", { name })
    );
  }

  function openCreateSheet() {
    if (overview?.doctor.available_bases.length && !newBase) {
      setNewBase(overview.doctor.available_bases[0]);
    }
    setShowCreate(true);
  }

  const doctor = overview?.doctor;
  const cabins = overview?.cabins ?? [];
  const activeCount = doctor?.running_vms.length ?? 0;
  const maxActive = doctor?.max_active_cabins ?? 1;
  const okChecks = doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const totalChecks = doctor?.checks.length ?? 0;
  const allChecksOk = totalChecks > 0 && okChecks === totalChecks;

  const selectedCabin =
    selection.kind === "cabin"
      ? cabins.find((c) => c.name === selection.name) ?? null
      : null;

  return (
    <div className="mac-shell">
      {/* ================= Left Native Sidebar ================= */}
      <aside className="sidebar">
        <div className="sidebar-drag-header" data-tauri-drag-region>
          <div className="sidebar-brand" data-tauri-drag-region>
            <img src={cabinIconUrl} alt="Cabin" className="sidebar-logo" />
            <span className="sidebar-brand-title">Cabin</span>
          </div>
          <div style={{ display: "flex", gap: 2 }}>
            <button
              className="icon-btn"
              title="刷新状态"
              disabled={loading || busyKey !== null}
              onClick={() => void refresh(true)}
            >
              <IconRefresh size={15} />
            </button>
            <button
              className="icon-btn"
              title="新建计算舱"
              disabled={busyKey !== null}
              onClick={openCreateSheet}
            >
              <IconPlus size={16} />
            </button>
          </div>
        </div>

        <div className="sidebar-scroll">
          <div className="nav-section">
            <div className="nav-section-label">
              <span>计算舱</span>
              <span>{cabins.length}</span>
            </div>

            {cabins.length === 0 ? (
              <div className="nav-empty-hint">
                点击右上角 + 创建你的第一个隔离计算舱
              </div>
            ) : (
              cabins.map((c) => {
                const isSelected =
                  selection.kind === "cabin" && selection.name === c.name;
                const isStreaming = Boolean(c.running && liveTiles[c.name]);
                return (
                  <button
                    key={c.name}
                    className={`nav-row ${isSelected ? "active" : ""}`}
                    onClick={() => {
                      setSelection({ kind: "cabin", name: c.name });
                      setTab("overview");
                    }}
                  >
                    <span className="nav-row-left">
                      <span
                        className={`dot ${c.running ? "running" : "stopped"}`}
                      />
                      <span className="nav-row-text">
                        <span className="nav-row-name">{c.name}</span>
                        <span className="nav-row-sub">
                          {c.cpu}C · {(c.memory_mb / 1024).toFixed(0)}G
                          {c.ip ? ` · ${c.ip}` : ""}
                        </span>
                      </span>
                    </span>
                    {isStreaming && <span className="pill ok">Live</span>}
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="sidebar-footer">
          <button
            className={`nav-row ${selection.kind === "doctor" ? "active" : ""}`}
            onClick={() => setSelection({ kind: "doctor" })}
          >
            <span className="nav-row-left">
              <IconShield size={15} />
              <span>环境与依赖</span>
            </span>
            {doctor && (
              <span className={`pill ${allChecksOk ? "ok" : "warn"}`}>
                {okChecks}/{totalChecks}
              </span>
            )}
          </button>

          <button
            className={`nav-row ${selection.kind === "mcp" ? "active" : ""}`}
            onClick={() => setSelection({ kind: "mcp" })}
          >
            <span className="nav-row-left">
              <IconPlug size={15} />
              <span>Agent / MCP 接入</span>
            </span>
          </button>

          {doctor && (
            <div className="host-meter">
              <div className="host-meter-row">
                <span>活跃配额</span>
                <strong>
                  {activeCount} / {maxActive} 台
                </strong>
              </div>
              <div className="meter-track">
                <div
                  className={`meter-fill ${activeCount >= maxActive ? "full" : ""}`}
                  style={{
                    width: `${Math.min(100, (activeCount / Math.max(1, maxActive)) * 100)}%`,
                  }}
                />
              </div>
              <div className="host-meter-row">
                <span>宿主机 {doctor.host_memory_gb} GB</span>
                <span>磁盘剩 {doctor.disk_free_gb} GB</span>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* ================= Right Main Workspace ================= */}
      <main className="main-pane">
        {selectedCabin ? (
          <>
            <header className="toolbar" data-tauri-drag-region>
              <div className="toolbar-title-group" data-tauri-drag-region>
                <h1 className="toolbar-title">
                  <span>{selectedCabin.name}</span>
                  <span
                    className={`pill ${selectedCabin.running ? "ok" : "neutral"}`}
                  >
                    <span
                      className={`dot ${selectedCabin.running ? "running" : "stopped"}`}
                    />
                    {selectedCabin.running ? "运行中" : "已停止"}
                  </span>
                </h1>
                <span className="toolbar-sub">
                  {selectedCabin.blueprint} · 底座 {selectedCabin.base_image} ·{" "}
                  {selectedCabin.isolate_audio ? "音频已隔离" : "音频共享"} ·{" "}
                  {selectedCabin.isolate_clipboard ? "剪贴板已隔离" : "剪贴板共享"}
                </span>
              </div>

              <div className="toolbar-actions">
                {selectedCabin.running ? (
                  <>
                    <button
                      className="btn primary"
                      disabled={busyKey !== null}
                      onClick={() => void handleOpenEmbedded(selectedCabin, false)}
                    >
                      <IconExpand size={14} />
                      {busyKey === `vnc:${selectedCabin.name}`
                        ? "连接中…"
                        : "接管桌面"}
                    </button>
                    <button
                      className="btn"
                      title="同步宿主机代理，让舱内浏览器与命令行均可访问外网"
                      disabled={busyKey !== null}
                      onClick={() => void handleSyncNetwork(selectedCabin.name)}
                    >
                      <IconGlobe size={14} />
                      {busyKey === `net:${selectedCabin.name}`
                        ? "同步网络中…"
                        : "同步外网"}
                    </button>
                    <button
                      className="btn"
                      disabled={busyKey !== null}
                      onClick={() => void handleStop(selectedCabin)}
                    >
                      <IconStop size={13} />
                      {busyKey === `stop:${selectedCabin.name}` ? "停止中…" : "停止"}
                    </button>
                  </>
                ) : (
                  <button
                    className="btn primary"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void handleStart(
                        selectedCabin,
                        activeCount >= maxActive
                      )
                    }
                  >
                    <IconPlay size={13} />
                    {busyKey === `start:${selectedCabin.name}`
                      ? "启动中…"
                      : activeCount >= maxActive
                        ? "切换启动"
                        : "静默启动"}
                  </button>
                )}

                <button
                  className="btn subtle"
                  title="打开产物收件箱"
                  disabled={busyKey !== null}
                  onClick={() => void handleOpenArtifacts(selectedCabin.name)}
                >
                  <IconFolder size={14} />
                  收件箱
                </button>
                <button
                  className="btn subtle"
                  title="删除计算舱"
                  disabled={busyKey !== null}
                  onClick={() => void handleDelete(selectedCabin.name)}
                >
                  <IconTrash size={14} />
                </button>
              </div>
            </header>

            <div className="stage-scroll">
              {notice && (
                <div className={`notice-banner ${notice.kind}`} role="status">
                  <span>{notice.text}</span>
                  <button className="btn subtle" onClick={() => setNotice(null)}>
                    关闭
                  </button>
                </div>
              )}

              {/* Hero Live Viewport */}
              <section className="hero-viewport">
                {selectedCabin.running && liveTiles[selectedCabin.name] ? (
                  <LiveDesktop
                    session={liveTiles[selectedCabin.name]}
                    viewOnly={true}
                    onDoubleClick={() =>
                      void handleOpenEmbedded(selectedCabin, false)
                    }
                  />
                ) : thumbs[selectedCabin.name] ? (
                  <img
                    src={thumbs[selectedCabin.name]}
                    alt={`${selectedCabin.name} 桌面画面`}
                    onClick={() => {
                      if (selectedCabin.running) {
                        void handleOpenEmbedded(selectedCabin, false);
                      }
                    }}
                  />
                ) : (
                  <div className="viewport-standby">
                    <div className="viewport-standby-icon">
                      <IconDisplay size={26} />
                    </div>
                    <h3>
                      {selectedCabin.running
                        ? "隔离桌面正在后台静默运行"
                        : "计算舱处于休眠停止状态"}
                    </h3>
                    <p>
                      {selectedCabin.running
                        ? "屏幕、键鼠、音频与剪贴板已与宿主机完全隔离。开启实时画面可直接在窗口内观看，或一键接管键鼠。"
                        : `${selectedCabin.cpu} 核 / ${(selectedCabin.memory_mb / 1024).toFixed(0)} GB 内存配额 · 当前占用 0 MB 宿主机内存`}
                    </p>
                    {!selectedCabin.running && (
                      <button
                        className="btn primary"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void handleStart(
                            selectedCabin,
                            activeCount >= maxActive
                          )
                        }
                      >
                        <IconPlay size={13} />
                        {busyKey === `start:${selectedCabin.name}`
                          ? "启动并等待就绪…"
                          : activeCount >= maxActive
                            ? "切换并静默启动"
                            : "静默启动计算舱"}
                      </button>
                    )}
                  </div>
                )}

                {selectedCabin.running && (
                  <div
                    className={`viewport-hud ${
                      !thumbs[selectedCabin.name] && !liveTiles[selectedCabin.name]
                        ? "pinned"
                        : ""
                    }`}
                  >
                    <button
                      className={`hud-btn ${liveTiles[selectedCabin.name] ? "active" : ""}`}
                      disabled={busyKey !== null}
                      onClick={() => void handleToggleLiveTile(selectedCabin)}
                    >
                      <IconEye size={14} />
                      {busyKey === `live:${selectedCabin.name}`
                        ? "连接实时流…"
                        : liveTiles[selectedCabin.name]
                          ? "实时监控中"
                          : "开启实时画面"}
                    </button>
                    <button
                      className="hud-btn"
                      disabled={busyKey !== null}
                      onClick={() => void handleCaptureThumb(selectedCabin.name)}
                    >
                      <IconCamera size={14} />
                      {busyKey === `thumb:${selectedCabin.name}`
                        ? "抓屏中…"
                        : "抓静态图"}
                    </button>
                    <button
                      className="hud-btn primary"
                      disabled={busyKey !== null}
                      onClick={() => void handleOpenEmbedded(selectedCabin, false)}
                    >
                      <IconExpand size={14} />
                      全窗键鼠接管
                    </button>
                    <button
                      className="hud-btn"
                      title="使用 macOS 原生屏幕共享打开"
                      disabled={busyKey !== null}
                      onClick={() => void handleOpenSystemDesktop(selectedCabin)}
                    >
                      <IconExternal size={14} />
                    </button>
                  </div>
                )}
              </section>

              {/* Segmented Inspector */}
              <div className="segmented-bar">
                <div className="segmented" role="tablist">
                  <button
                    className={`seg-item ${tab === "overview" ? "active" : ""}`}
                    onClick={() => setTab("overview")}
                  >
                    <IconDisplay size={13} /> 概览
                  </button>
                  <button
                    className={`seg-item ${tab === "snapshots" ? "active" : ""}`}
                    onClick={() => setTab("snapshots")}
                  >
                    <IconClock size={13} /> 快照回滚 ({selectedCabin.snapshots.length})
                  </button>
                  <button
                    className={`seg-item ${tab === "health" ? "active" : ""}`}
                    onClick={() => {
                      setTab("health");
                      if (
                        selectedCabin.running &&
                        !guestHealth[selectedCabin.name]
                      ) {
                        void handleProbeHealth(selectedCabin.name);
                      }
                    }}
                  >
                    <IconShield size={13} /> 舱内体检
                  </button>
                  <button
                    className={`seg-item ${tab === "exec" ? "active" : ""}`}
                    onClick={() => setTab("exec")}
                  >
                    <IconTerminal size={13} /> 终端命令
                  </button>
                </div>

                {tab === "health" && selectedCabin.running && (
                  <button
                    className="btn subtle"
                    disabled={busyKey !== null}
                    onClick={() => void handleProbeHealth(selectedCabin.name)}
                  >
                    <IconRefresh size={13} />
                    {busyKey === `health:${selectedCabin.name}`
                      ? "检测中…"
                      : "重新体检"}
                  </button>
                )}
              </div>

              {/* Tab 1: Overview */}
              {tab === "overview" && (
                <section className="grouped-card">
                  <div className="grouped-row">
                    <span className="row-key">虚拟实例标识</span>
                    <span className="row-val mono selectable">
                      {selectedCabin.vm_name}
                    </span>
                  </div>
                  <div className="grouped-row">
                    <span className="row-key">资源配额与磁盘</span>
                    <span className="row-val">
                      {selectedCabin.cpu} 核 CPU ·{" "}
                      {(selectedCabin.memory_mb / 1024).toFixed(1)} GB 内存 · 磁盘{" "}
                      {selectedCabin.disk_size_gb} GB
                    </span>
                  </div>
                  <div className="grouped-row">
                    <span className="row-key">内网地址与远程桌面</span>
                    <span className="row-val mono selectable">
                      {selectedCabin.ip ?? "未运行"}
                    </span>
                  </div>
                  <div className="grouped-row">
                    <span className="row-key">硬件隔离边界</span>
                    <span className="row-val">
                      后台无窗 · {selectedCabin.isolate_audio ? "音频已屏蔽" : "音频共享"} ·{" "}
                      {selectedCabin.isolate_clipboard ? "剪贴板已隔离" : "剪贴板共享"}
                    </span>
                  </div>
                  <div className="grouped-row">
                    <span className="row-key">宿主机产物收件箱</span>
                    <span className="row-val">
                      <span className="mono selectable">
                        {selectedCabin.artifacts_dir}
                      </span>
                      <button
                        className="btn subtle"
                        onClick={() =>
                          void handleOpenArtifacts(selectedCabin.name)
                        }
                      >
                        在访达中显示
                      </button>
                    </span>
                  </div>
                </section>
              )}

              {/* Tab 2: Snapshots */}
              {tab === "snapshots" && (
                <section className="grouped-card">
                  <div className="inline-bar">
                    <input
                      className="input"
                      placeholder="输入快照标签（如 before-refactor），基于 APFS 秒级克隆"
                      value={snapInput[selectedCabin.name] ?? ""}
                      onChange={(e) =>
                        setSnapInput((prev) => ({
                          ...prev,
                          [selectedCabin.name]: e.target.value,
                        }))
                      }
                    />
                    <button
                      className="btn primary"
                      disabled={busyKey !== null}
                      onClick={() => void handleSnapshot(selectedCabin.name)}
                    >
                      {busyKey === `snap:${selectedCabin.name}`
                        ? "创建快照中…"
                        : "创建快照"}
                    </button>
                  </div>
                  {selectedCabin.snapshots.length === 0 ? (
                    <div className="grouped-row">
                      <span className="row-val" style={{ textAlign: "left" }}>
                        还没有快照。让 Agent 执行大改或系统配置前，建议先打一个安全点。
                      </span>
                    </div>
                  ) : (
                    selectedCabin.snapshots.map((s) => (
                      <div key={s.tag} className="grouped-row">
                        <div>
                          <div className="row-key">{s.tag}</div>
                          <div className="row-sub">
                            {new Date(s.created_at * 1000).toLocaleString()}
                            {s.note ? ` · ${s.note}` : ""}
                          </div>
                        </div>
                        <button
                          className="btn"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void handleRollback(selectedCabin.name, s.tag)
                          }
                        >
                          回滚到此快照
                        </button>
                      </div>
                    ))
                  )}
                </section>
              )}

              {/* Tab 3: Guest Health */}
              {tab === "health" && (
                <section className="grouped-card">
                  {!selectedCabin.running ? (
                    <div className="grouped-row">
                      <span className="row-val" style={{ textAlign: "left" }}>
                        请先启动「{selectedCabin.name}」后再进行舱内依赖体检。
                      </span>
                    </div>
                  ) : !guestHealth[selectedCabin.name] ? (
                    <div className="grouped-row">
                      <span className="row-val" style={{ textAlign: "left" }}>
                        {busyKey === `health:${selectedCabin.name}`
                          ? "正在检测舱内 VNC、Git、Node、Rust、Pi 与 BlackHole 声卡…"
                          : "点击右上角「重新体检」扫描舱内全部工具链。"}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="grouped-row">
                        <span className="row-key">舱内 macOS 版本</span>
                        <span className="row-val mono">
                          macOS {guestHealth[selectedCabin.name].macos_version}
                        </span>
                      </div>
                      {guestHealth[selectedCabin.name].checks.map((c) => (
                        <div key={c.id} className="grouped-row">
                          <span className="row-key">
                            <span className={`dot ${c.status}`} />
                            {c.label}
                          </span>
                          <span className="row-val">{c.detail}</span>
                          {c.hint && (
                            <span className="row-sub mono">
                              安装建议：{c.hint}
                            </span>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                </section>
              )}

              {/* Tab 4: Quick Exec */}
              {tab === "exec" && (
                <section className="grouped-card">
                  {!selectedCabin.running ? (
                    <div className="grouped-row">
                      <span className="row-val" style={{ textAlign: "left" }}>
                        计算舱未运行，启动后可在此直接向舱内发送命令。
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="inline-bar">
                        <input
                          className="input mono"
                          placeholder="输入舱内 Shell 命令，如 sw_vers 或 ls -la ~"
                          value={execInput[selectedCabin.name] ?? ""}
                          onChange={(e) =>
                            setExecInput((prev) => ({
                              ...prev,
                              [selectedCabin.name]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              void handleExec(selectedCabin.name);
                            }
                          }}
                        />
                        <button
                          className="btn primary"
                          disabled={busyKey !== null}
                          onClick={() => void handleExec(selectedCabin.name)}
                        >
                          {busyKey === `exec:${selectedCabin.name}`
                            ? "运行中…"
                            : "执行"}
                        </button>
                      </div>
                      {execOutput[selectedCabin.name] && (
                        <pre className="terminal-out">
                          {`$ exit=${execOutput[selectedCabin.name].exit_code}\n${execOutput[selectedCabin.name].stdout}${
                            execOutput[selectedCabin.name].stderr
                              ? `\n[stderr]\n${execOutput[selectedCabin.name].stderr}`
                              : ""
                          }`}
                        </pre>
                      )}
                    </>
                  )}
                </section>
              )}
            </div>
          </>
        ) : selection.kind === "mcp" ? (
          <>
            <header className="toolbar" data-tauri-drag-region>
              <div className="toolbar-title-group" data-tauri-drag-region>
                <h1 className="toolbar-title">Agent 与 MCP 接入</h1>
                <span className="toolbar-sub">
                  独立于任意框架，Pi / FlyAgent / Claude Code / Cursor 均可直接控制全部隔离计算舱
                </span>
              </div>
              <button
                className="btn primary"
                onClick={() => {
                  void navigator.clipboard.writeText(MCP_SNIPPET);
                  flash("ok", "已复制 MCP 配置 JSON");
                }}
              >
                <IconCopy size={14} /> 复制 MCP 配置
              </button>
            </header>

            <div className="stage-scroll">
              {notice && (
                <div className={`notice-banner ${notice.kind}`}>
                  <span>{notice.text}</span>
                  <button className="btn subtle" onClick={() => setNotice(null)}>
                    关闭
                  </button>
                </div>
              )}

              <section className="grouped-card">
                <div className="grouped-row">
                  <span className="row-key">标准 stdio MCP Server（14 个工具）</span>
                  <span className="pill ok">开箱即用</span>
                </div>
                <pre className="terminal-out">{MCP_SNIPPET}</pre>
              </section>

              <section className="grouped-card">
                <div className="grouped-row">
                  <span className="row-key">本机 CLI 路径</span>
                  <span className="row-val mono selectable">
                    ~/.local/bin/cabin
                  </span>
                </div>
                <div className="grouped-row">
                  <span className="row-key">Pi Skill 自动加载路径</span>
                  <span className="row-val mono selectable">
                    ~/.pi/agent/skills/cabin/SKILL.md
                  </span>
                </div>
                <div className="grouped-row">
                  <span className="row-key">常用调度命令</span>
                  <span className="row-val mono selectable">
                    cabin start &lt;name&gt; --switch · cabin snapshot · cabin pull
                  </span>
                </div>
              </section>
            </div>
          </>
        ) : (
          <>
            <header className="toolbar" data-tauri-drag-region>
              <div className="toolbar-title-group" data-tauri-drag-region>
                <h1 className="toolbar-title">宿主机环境与依赖体检</h1>
                <span className="toolbar-sub">
                  实时校验虚拟化引擎、远程接管组件、黄金底座镜像与磁盘空间
                </span>
              </div>
              <div className="toolbar-actions">
                <button
                  className="btn"
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <IconRefresh size={14} /> 重新检查
                </button>
                <button className="btn primary" onClick={openCreateSheet}>
                  <IconPlus size={14} /> 新建计算舱
                </button>
              </div>
            </header>

            <div className="stage-scroll">
              {notice && (
                <div className={`notice-banner ${notice.kind}`}>
                  <span>{notice.text}</span>
                  <button className="btn subtle" onClick={() => setNotice(null)}>
                    关闭
                  </button>
                </div>
              )}

              {cabins.length === 0 && !loading && (
                <section className="grouped-card">
                  <div className="welcome-stage">
                    <img
                      src={cabinIconUrl}
                      alt="Cabin"
                      className="welcome-logo"
                    />
                    <h2>给每个 AI 项目一间独立计算舱</h2>
                    <p>
                      将键鼠、屏幕、音频、剪贴板与编译环境彻底隔离。Agent
                      在舱内全真操作桌面和跑测试时，绝不打扰宿主机面前的你。
                    </p>
                    <button className="btn primary" onClick={openCreateSheet}>
                      <IconPlus size={14} /> 创建第一个计算舱
                    </button>
                  </div>
                </section>
              )}

              {doctor && (
                <section className="grouped-card">
                  {doctor.checks.map((c) => (
                    <div key={c.id} className="grouped-row">
                      <span className="row-key">
                        <span className={`dot ${c.status}`} />
                        {c.label}
                      </span>
                      <span className="row-val">{c.detail}</span>
                      {c.hint && <span className="row-sub">建议：{c.hint}</span>}
                    </div>
                  ))}
                </section>
              )}
            </div>
          </>
        )}
      </main>

      {/* ================= Full-Window Embedded Takeover ================= */}
      {takeover && (
        <div className="takeover-shell">
          <div className="takeover-bar" data-tauri-drag-region>
            <div className="takeover-meta">
              <span
                className={`dot ${takeover.connStatus === "connected" ? "running" : "warn"}`}
              />
              <strong>{takeover.cabin.name}</strong>
              <span style={{ color: "rgba(255,255,255,0.52)" }}>
                {takeover.session.ip}
              </span>
            </div>

            <div className="takeover-segmented">
              <button
                className={`takeover-seg-btn ${takeover.viewOnly ? "active" : ""}`}
                onClick={() =>
                  setTakeover((p) => (p ? { ...p, viewOnly: true } : null))
                }
              >
                仅观看
              </button>
              <button
                className={`takeover-seg-btn ${!takeover.viewOnly ? "active" : ""}`}
                onClick={() =>
                  setTakeover((p) => (p ? { ...p, viewOnly: false } : null))
                }
              >
                键鼠接管
              </button>
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="hud-btn"
                onClick={() => void handleOpenSystemDesktop(takeover.cabin)}
              >
                <IconExternal size={14} /> 系统屏幕共享
              </button>
              <button
                className="hud-btn primary"
                onClick={() => setTakeover(null)}
              >
                完成
              </button>
            </div>
          </div>

          <div className="takeover-stage">
            <LiveDesktop
              session={takeover.session}
              viewOnly={takeover.viewOnly}
              onStatusChange={(s) =>
                setTakeover((p) => (p ? { ...p, connStatus: s } : null))
              }
            />
          </div>
        </div>
      )}

      {/* ================= macOS Create Sheet ================= */}
      {showCreate && (
        <div
          className="sheet-backdrop"
          onClick={() => {
            if (busyKey === null) setShowCreate(false);
          }}
        >
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <h2>新建独立计算舱</h2>
              <p>
                基于 APFS 写时复制秒级克隆，默认隔离屏幕、键鼠、音频与剪贴板。
              </p>
            </div>

            <div className="field">
              <label>计算舱名称</label>
              <input
                className="input"
                placeholder="例如 chatfly-dev 或 traybox-e2e"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                autoFocus
              />
            </div>

            <div className="field">
              <label>场景配方</label>
              <select
                className="select"
                value={newBlueprint}
                onChange={(e) => {
                  const id = e.target.value;
                  setNewBlueprint(id);
                  const bp = overview?.blueprints.find((b) => b.id === id);
                  if (bp) {
                    setNewCpu(bp.default_cpu);
                    setNewMemory(bp.default_memory_mb);
                  }
                }}
              >
                {(overview?.blueprints ?? []).map((bp) => (
                  <option key={bp.id} value={bp.id}>
                    {bp.id} — {bp.description}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>黄金底座镜像</label>
              <select
                className="select"
                value={newBase}
                onChange={(e) => setNewBase(e.target.value)}
              >
                <option value="">按配方自动匹配本机底座</option>
                {(doctor?.available_bases ?? []).map((base) => (
                  <option key={base} value={base}>
                    {base}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-grid-2">
              <div className="field">
                <label>CPU 核数</label>
                <select
                  className="select"
                  value={newCpu}
                  onChange={(e) => setNewCpu(Number(e.target.value))}
                >
                  <option value={2}>2 核（轻量 / E2E）</option>
                  <option value={4}>4 核（舱内编译）</option>
                </select>
              </div>
              <div className="field">
                <label>内存配额</label>
                <select
                  className="select"
                  value={newMemory}
                  onChange={(e) => setNewMemory(Number(e.target.value))}
                >
                  <option value={4096}>4 GB（16G 宿主机推荐）</option>
                  <option value={6144}>6 GB（平衡）</option>
                  <option value={8192}>8 GB（重编译）</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label>硬件隔离</label>
              <label className="switch-row">
                <span>屏蔽舱内音频透传到宿主机</span>
                <input
                  type="checkbox"
                  checked={isolateAudio}
                  onChange={(e) => setIsolateAudio(e.target.checked)}
                />
              </label>
              <label className="switch-row">
                <span>屏蔽宿主机与舱内剪贴板串扰</span>
                <input
                  type="checkbox"
                  checked={isolateClipboard}
                  onChange={(e) => setIsolateClipboard(e.target.checked)}
                />
              </label>
            </div>

            <div className="sheet-footer">
              <button
                className="btn"
                disabled={busyKey !== null}
                onClick={() => setShowCreate(false)}
              >
                取消
              </button>
              <button
                className="btn primary"
                disabled={busyKey !== null}
                onClick={() => void handleCreate()}
              >
                {busyKey === "create" ? "克隆中…" : "创建计算舱"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
