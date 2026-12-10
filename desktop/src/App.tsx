import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import cabinIcon from "./cabin-icon.png";
import {
  IconActivity,
  IconCamera,
  IconCheck,
  IconClock,
  IconCopy,
  IconDisplay,
  IconExpand,
  IconExternal,
  IconEye,
  IconFolder,
  IconPlay,
  IconPlug,
  IconPlus,
  IconRefresh,
  IconShield,
  IconStop,
  IconTerminal,
  IconTrash,
} from "./Icons";
import { LiveDesktop } from "./LiveDesktop";
import type {
  CabinEvent,
  CabinStatus,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  McpClientStatus,
  McpProbeResult,
  NetworkState,
  OverviewPayload,
} from "./types";

type NavMode =
  | { kind: "cabin"; name: string }
  | { kind: "env" }
  | { kind: "mcp" };

type InspectorTab = "overview" | "activity" | "snapshots" | "health" | "terminal";

interface TerminalEntry {
  id: number;
  command: string;
  output: ExecOutput;
}

function formatTime(epochSecs: number): string {
  if (!epochSecs) return "—";
  return new Date(epochSecs * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function callerLabel(caller: string): string {
  switch (caller) {
    case "mcp":
      return "MCP";
    case "cli":
      return "CLI";
    case "desktop":
      return "总控台";
    case "supervisor":
      return "守护";
    default:
      return caller;
  }
}

export function App() {
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [nav, setNav] = useState<NavMode>({ kind: "env" });
  const [tab, setTab] = useState<InspectorTab>("overview");

  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [liveTiles, setLiveTiles] = useState<Record<string, EmbeddedVncSession>>({});
  const [networkStates, setNetworkStates] = useState<Record<string, NetworkState>>({});
  const [guestHealth, setGuestHealth] = useState<Record<string, GuestHealth>>({});
  const [events, setEvents] = useState<CabinEvent[]>([]);

  // MCP 生态与实时自检
  const [mcpClients, setMcpClients] = useState<McpClientStatus[]>([]);
  const [mcpProbe, setMcpProbe] = useState<McpProbeResult | null>(null);

  // 全窗内嵌键鼠接管
  const [takeover, setTakeover] = useState<{
    cabin: string;
    session: EmbeddedVncSession;
    viewOnly: boolean;
  } | null>(null);

  // 终端控制台状态
  const [termInput, setTermInput] = useState("");
  const [termLogs, setTermLogs] = useState<Record<string, TerminalEntry[]>>({});
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histCursor, setHistCursor] = useState(-1);
  const termBodyRef = useRef<HTMLDivElement | null>(null);

  // 快照新建输入
  const [snapTag, setSnapTag] = useState("");
  const [snapNote, setSnapNote] = useState("");

  // 新建计算舱弹窗
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newBlueprint, setNewBlueprint] = useState("macos-gui-audio");
  const [newBase, setNewBase] = useState("");
  const [newCpu, setNewCpu] = useState("2");
  const [newMem, setNewMem] = useState("4096");
  const [newProject, setNewProject] = useState("");
  const [isoAudio, setIsoAudio] = useState(true);
  const [isoClipboard, setIsoClipboard] = useState(true);

  function flash(kind: "ok" | "err", text: string) {
    setBanner({ kind, text });
  }

  async function refresh(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await invoke<OverviewPayload>("get_overview");
      setData(res);
      setNav((prev) => {
        if (prev.kind === "cabin" && res.cabins.some((c) => c.name === prev.name)) {
          return prev;
        }
        if (prev.kind === "env" || prev.kind === "mcp") {
          return res.cabins.length > 0 && !data
            ? { kind: "cabin", name: res.cabins[0].name }
            : prev;
        }
        return res.cabins.length > 0
          ? { kind: "cabin", name: res.cabins[0].name }
          : { kind: "env" };
      });

      for (const c of res.cabins) {
        void invoke<string | null>("read_cached_thumb", { name: c.name })
          .then((url) => {
            if (url) {
              setThumbs((prev) => ({ ...prev, [c.name]: url }));
            } else if (c.running) {
              void invoke<string>("capture_cabin_thumb", { name: c.name })
                .then((fresh) => setThumbs((prev) => ({ ...prev, [c.name]: fresh })))
                .catch(() => {});
            }
          })
          .catch(() => {});

        if (c.running) {
          void invoke<NetworkState>("get_cabin_network", { name: c.name })
            .then((ns) => setNetworkStates((prev) => ({ ...prev, [c.name]: ns })))
            .catch(() => {});
        }
      }
    } catch (err) {
      flash("err", `加载状态失败：${String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function refreshEvents(cabin?: string) {
    try {
      const list = await invoke<CabinEvent[]>("list_cabin_events", {
        cabin: cabin ?? null,
        limit: 40,
      });
      setEvents(list);
    } catch {
      // 忽略日志读取异常
    }
  }

  async function refreshMcpClients() {
    try {
      const list = await invoke<McpClientStatus[]>("detect_mcp_clients");
      setMcpClients(list);
    } catch {
      // 忽略
    }
  }

  useEffect(() => {
    void refresh();
    void refreshMcpClients();
    const timer = window.setInterval(() => void refresh(true), 20000);
    return () => window.clearInterval(timer);
  }, []);

  const selectedCabin: CabinStatus | null = useMemo(() => {
    if (!data || nav.kind !== "cabin") return null;
    return data.cabins.find((c) => c.name === nav.name) ?? null;
  }, [data, nav]);

  useEffect(() => {
    if (selectedCabin && tab === "activity") {
      void refreshEvents(selectedCabin.name);
    }
  }, [selectedCabin?.name, tab]);

  useEffect(() => {
    if (nav.kind === "mcp") {
      void refreshMcpClients();
    }
  }, [nav.kind]);

  useEffect(() => {
    if (termBodyRef.current) {
      termBodyRef.current.scrollTop = termBodyRef.current.scrollHeight;
    }
  }, [termLogs, selectedCabin?.name]);

  async function withBusy<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    setBusyKey(key);
    try {
      return await fn();
    } catch (err) {
      flash("err", String(err));
      return null;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStart(cabin: CabinStatus, autoSwitch: boolean) {
    const res = await withBusy(`start:${cabin.name}`, () =>
      invoke<CabinStatus>("start_cabin", { name: cabin.name, autoSwitch })
    );
    if (res) {
      flash("ok", `${cabin.name} 已在后台就绪（${res.ip ?? "已连接"}）`);
      await refresh(true);
      await handleCaptureThumb(cabin.name, true);
    }
  }

  async function handleStop(cabin: CabinStatus) {
    const res = await withBusy(`stop:${cabin.name}`, () =>
      invoke<CabinStatus>("stop_cabin", { name: cabin.name })
    );
    if (res) {
      setLiveTiles((prev) => {
        const next = { ...prev };
        delete next[cabin.name];
        return next;
      });
      setNetworkStates((prev) => {
        const next = { ...prev };
        delete next[cabin.name];
        return next;
      });
      if (takeover?.cabin === cabin.name) setTakeover(null);
      await invoke("close_embedded_vnc", { name: cabin.name }).catch(() => {});
      flash("ok", `${cabin.name} 已停止并释放内存`);
      await refresh(true);
    }
  }

  async function handleHealNetwork(name: string) {
    const res = await withBusy(`net:${name}`, () =>
      invoke<NetworkState>("heal_cabin_network", { name })
    );
    if (res) {
      setNetworkStates((prev) => ({ ...prev, [name]: res }));
      flash(res.online ? "ok" : "err", res.summary);
    }
  }

  async function handleCaptureThumb(name: string, quiet = false) {
    const url = await withBusy(`thumb:${name}`, () =>
      invoke<string>("capture_cabin_thumb", { name })
    );
    if (url) {
      setThumbs((prev) => ({ ...prev, [name]: url }));
      if (!quiet) flash("ok", "画面预览已更新");
    }
  }

  async function handleToggleLiveTile(name: string) {
    if (liveTiles[name]) {
      setLiveTiles((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
      if (takeover?.cabin !== name) {
        await invoke("close_embedded_vnc", { name }).catch(() => {});
      }
      return;
    }
    const session = await withBusy(`live:${name}`, () =>
      invoke<EmbeddedVncSession>("open_embedded_vnc", { name })
    );
    if (session) {
      setLiveTiles((prev) => ({ ...prev, [name]: session }));
    }
  }

  async function handleOpenEmbeddedTakeover(name: string) {
    const session = await withBusy(`takeover:${name}`, () =>
      invoke<EmbeddedVncSession>("open_embedded_vnc", { name })
    );
    if (session) {
      setTakeover({ cabin: name, session, viewOnly: false });
    }
  }

  async function handleCloseTakeover() {
    if (!takeover) return;
    const name = takeover.cabin;
    setTakeover(null);
    if (!liveTiles[name]) {
      await invoke("close_embedded_vnc", { name }).catch(() => {});
    }
  }

  async function handleOpenSystemScreenSharing(name: string) {
    await withBusy(`open:${name}`, () => invoke<string>("open_cabin_desktop", { name }));
  }

  async function handleOpenArtifacts(name: string) {
    await withBusy(`art:${name}`, () => invoke<string>("open_artifacts_folder", { name }));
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

  async function handleSnapshot(name: string) {
    const tag = snapTag.trim();
    if (!tag) return;
    const res = await withBusy(`snap:${name}`, () =>
      invoke("snapshot_cabin", { name, tag, note: snapNote.trim() || null })
    );
    if (res) {
      setSnapTag("");
      setSnapNote("");
      flash("ok", `已创建快照 ${tag}`);
      await refresh(true);
    }
  }

  async function handleRollback(name: string, tag: string) {
    if (!window.confirm(`确定将 ${name} 回滚到快照 "${tag}"？当前未保存状态将被替换。`)) {
      return;
    }
    const res = await withBusy(`rb:${name}:${tag}`, () =>
      invoke<CabinStatus>("rollback_cabin", { name, tag })
    );
    if (res) {
      flash("ok", `已回滚至快照 ${tag}`);
      await refresh(true);
    }
  }

  async function handleDelete(name: string) {
    if (!window.confirm(`永久删除计算舱 "${name}" 及其全部快照？此操作不可撤销。`)) {
      return;
    }
    const res = await withBusy(`del:${name}`, () => invoke("delete_cabin", { name }));
    if (res !== null) {
      flash("ok", `已删除 ${name}`);
      await refresh(true);
    }
  }

  async function handleExec(name: string) {
    const cmd = termInput.trim();
    if (!cmd) return;
    setTermInput("");
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 30));
    setHistCursor(-1);
    const out = await withBusy(`exec:${name}`, () =>
      invoke<ExecOutput>("exec_cabin_command", { name, command: cmd, forwardAgent: false })
    );
    if (out) {
      setTermLogs((prev) => ({
        ...prev,
        [name]: [...(prev[name] ?? []), { id: Date.now(), command: cmd, output: out }],
      }));
    }
  }

  async function handleCreateSubmit() {
    const name = newName.trim();
    if (!name) return;
    const res = await withBusy("create", () =>
      invoke<CabinStatus>("create_cabin", {
        req: {
          name,
          blueprint: newBlueprint,
          base_image: newBase.trim() || null,
          cpu: Number(newCpu) || 2,
          memory_mb: Number(newMem) || 4096,
          project: newProject.trim() || null,
          isolate_audio: isoAudio,
          isolate_clipboard: isoClipboard,
        },
      })
    );
    if (res) {
      setShowCreate(false);
      setNewName("");
      setNewProject("");
      setNav({ kind: "cabin", name: res.name });
      flash("ok", `已创建计算舱 ${res.name}`);
      await refresh(true);
    }
  }

  async function handleToggleMcpClient(client: McpClientStatus) {
    const res = await withBusy(`mcp:${client.id}`, () =>
      invoke<McpClientStatus>("configure_mcp_client", {
        clientId: client.id,
        enable: !client.configured,
      })
    );
    if (res) {
      await refreshMcpClients();
      flash(
        "ok",
        res.configured
          ? `已为 ${res.name} 写入 Cabin MCP 配置`
          : `已从 ${res.name} 移除 Cabin MCP 配置`
      );
    }
  }

  async function handleTestMcp() {
    const res = await withBusy("mcp:probe", () => invoke<McpProbeResult>("test_mcp_server"));
    if (res) {
      setMcpProbe(res);
      flash(
        res.ok ? "ok" : "err",
        res.ok
          ? `MCP 通信正常（${res.protocol_version} · ${res.tool_count} 工具 · ${res.latency_ms}ms）`
          : res.error ?? "MCP 握手失败"
      );
    }
  }

  const activeCount = data ? data.cabins.filter((c) => c.running).length : 0;
  const maxActive = data?.doctor.max_active_cabins ?? 1;
  const quotaPct = Math.min(100, Math.round((activeCount / Math.max(1, maxActive)) * 100));
  const envOkCount = data?.doctor.checks.filter((c) => c.status === "ok").length ?? 0;
  const envTotal = data?.doctor.checks.length ?? 0;
  const configuredClientsCount = mcpClients.filter((c) => c.configured).length;

  const cabinBin = data?.cabin_bin ?? "cabin";
  const genericMcpSnippet = JSON.stringify(
    { mcpServers: { cabin: { command: cabinBin, args: ["mcp"] } } },
    null,
    2
  );

  const selectedNet = selectedCabin ? networkStates[selectedCabin.name] : undefined;

  return (
    <div className="app-shell">
      {/* ================= Sidebar ================= */}
      <aside className="sidebar">
        <div className="sidebar-drag" />
        <div className="sidebar-brand">
          <div className="brand-id">
            <img src={cabinIcon} alt="Cabin" className="brand-icon" />
            <span className="brand-name">Cabin</span>
          </div>
          <div className="brand-actions">
            <button
              className="icon-btn"
              title="刷新状态"
              disabled={busyKey !== null}
              onClick={() => void refresh()}
            >
              <IconRefresh size={14} />
            </button>
            <button
              className="icon-btn"
              title="新建计算舱"
              onClick={() => setShowCreate(true)}
            >
              <IconPlus size={15} />
            </button>
          </div>
        </div>

        <div className="sidebar-scroll">
          <div className="sidebar-section-label">
            <span>计算舱</span>
            <span>{data?.cabins.length ?? 0}</span>
          </div>

          {data && data.cabins.length === 0 && (
            <div className="sidebar-empty">暂无计算舱，点击右上角 + 创建</div>
          )}

          {data?.cabins.map((c) => {
            const isSelected = nav.kind === "cabin" && nav.name === c.name;
            return (
              <button
                key={c.name}
                className={`sidebar-item ${isSelected ? "active" : ""}`}
                onClick={() => {
                  setNav({ kind: "cabin", name: c.name });
                  setTab("overview");
                }}
              >
                <span className={`dot ${c.running ? "ok" : "idle"}`} />
                <div className="sidebar-item-meta">
                  <div className="sidebar-item-name">{c.name}</div>
                  <div className="sidebar-item-sub">
                    {c.cpu}C · {Math.round(c.memory_mb / 1024)}G
                    {c.running && c.ip ? ` · ${c.ip}` : " · 已停止"}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="sidebar-footer">
          <button
            className={`nav-row ${nav.kind === "mcp" ? "active" : ""}`}
            onClick={() => setNav({ kind: "mcp" })}
          >
            <span className="nav-row-left">
              <IconPlug size={14} />
              Agent 与 MCP
            </span>
            <span className="nav-count">
              {configuredClientsCount > 0 ? `${configuredClientsCount} 已接入` : "配置"}
            </span>
          </button>

          <button
            className={`nav-row ${nav.kind === "env" ? "active" : ""}`}
            onClick={() => setNav({ kind: "env" })}
          >
            <span className="nav-row-left">
              <IconShield size={14} />
              宿主机环境
            </span>
            <span className={`nav-count ${envOkCount < envTotal ? "warn" : ""}`}>
              {envOkCount}/{envTotal}
            </span>
          </button>

          <div className="quota-card">
            <div className="quota-row">
              <span>运行配额</span>
              <span>
                {activeCount} / {maxActive}
              </span>
            </div>
            <div className="quota-track">
              <div
                className={`quota-fill ${activeCount >= maxActive ? "full" : ""}`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
            <div className="quota-row">
              <span>内存 {data?.doctor.host_memory_gb ?? "—"} GB</span>
              <span>磁盘余 {data?.doctor.disk_free_gb ?? "—"} GB</span>
            </div>
          </div>
        </div>
      </aside>

      {/* ================= Main Workspace ================= */}
      <main className="main">
        {nav.kind === "cabin" && selectedCabin && (
          <>
            <header className="topbar">
              <div className="topbar-title-wrap">
                <div className="topbar-title-row">
                  <h1 className="topbar-title">{selectedCabin.name}</h1>
                  <span className={`status-label ${selectedCabin.running ? "ok" : ""}`}>
                    <span className={`dot ${selectedCabin.running ? "ok" : "idle"}`} />
                    {selectedCabin.running ? "运行中" : "已停止"}
                  </span>
                </div>
                <div className="topbar-sub">
                  <span>{selectedCabin.blueprint}</span>
                  <span>·</span>
                  <span>底座 {selectedCabin.base_image}</span>
                  {selectedCabin.running && selectedNet && (
                    <>
                      <span>·</span>
                      <span
                        className={`net-inline ${selectedNet.online ? "" : "degraded"}`}
                      >
                        {selectedNet.summary}
                        {!selectedNet.online && (
                          <button
                            className="inline-link-btn"
                            disabled={busyKey !== null}
                            onClick={() => void handleHealNetwork(selectedCabin.name)}
                          >
                            {busyKey === `net:${selectedCabin.name}`
                              ? "重连中…"
                              : "重新连接"}
                          </button>
                        )}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="topbar-actions">
                {!selectedCabin.running ? (
                  <button
                    className="btn btn-primary"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void handleStart(selectedCabin, activeCount >= maxActive)
                    }
                  >
                    <IconPlay size={13} />
                    {busyKey === `start:${selectedCabin.name}`
                      ? "启动中…"
                      : activeCount >= maxActive
                        ? "切换启动"
                        : "启动"}
                  </button>
                ) : (
                  <>
                    <button
                      className="btn btn-primary"
                      disabled={busyKey !== null}
                      onClick={() => void handleOpenEmbeddedTakeover(selectedCabin.name)}
                    >
                      <IconExpand size={13} />
                      {busyKey === `takeover:${selectedCabin.name}`
                        ? "连接中…"
                        : "接管桌面"}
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
                )}

                <button
                  className="btn"
                  title="打开宿主机共享收件箱"
                  onClick={() => void handleOpenArtifacts(selectedCabin.name)}
                >
                  <IconFolder size={13} />
                  收件箱
                </button>
                <button
                  className="btn btn-icon-only btn-danger"
                  title="删除计算舱"
                  disabled={busyKey !== null}
                  onClick={() => void handleDelete(selectedCabin.name)}
                >
                  <IconTrash size={13} />
                </button>
              </div>
            </header>

            {banner && (
              <div className={`toast ${banner.kind === "err" ? "err" : ""}`}>
                <span>{banner.text}</span>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => setBanner(null)}
                >
                  关闭
                </button>
              </div>
            )}

            <div className="main-body">
              {/* Hero Studio Black Viewport */}
              <section className="hero-viewport">
                {selectedCabin.running && liveTiles[selectedCabin.name] ? (
                  <div
                    style={{ width: "100%", height: "100%", cursor: "pointer" }}
                    onDoubleClick={() =>
                      void handleOpenEmbeddedTakeover(selectedCabin.name)
                    }
                    title="双击进入键鼠接管"
                  >
                    <LiveDesktop
                      session={liveTiles[selectedCabin.name]}
                      viewOnly
                    />
                  </div>
                ) : thumbs[selectedCabin.name] ? (
                  <img
                    src={thumbs[selectedCabin.name]}
                    alt={`${selectedCabin.name} 桌面画面`}
                  />
                ) : (
                  <div className="viewport-standby">
                    <div className="viewport-standby-icon">
                      <IconDisplay size={22} />
                    </div>
                    <h3>
                      {selectedCabin.running ? "桌面画面待加载" : "计算舱未启动"}
                    </h3>
                    <p>
                      {selectedCabin.running
                        ? "可在下方浮层开启实时画面，或直接点击右上角「接管桌面」。"
                        : "启动后在后台独立运行，键鼠、音频与剪贴板均与宿主机隔离。"}
                    </p>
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
                      className={`hud-btn ${
                        liveTiles[selectedCabin.name] ? "active" : ""
                      }`}
                      disabled={busyKey !== null}
                      onClick={() => void handleToggleLiveTile(selectedCabin.name)}
                    >
                      <IconEye size={13} />
                      {liveTiles[selectedCabin.name]
                        ? "停止实时"
                        : busyKey === `live:${selectedCabin.name}`
                          ? "连接中…"
                          : "实时画面"}
                    </button>
                    <button
                      className="hud-btn"
                      disabled={busyKey !== null}
                      onClick={() => void handleCaptureThumb(selectedCabin.name)}
                    >
                      <IconCamera size={13} />
                      刷新抓图
                    </button>
                    <span className="hud-sep" />
                    <button
                      className="hud-btn"
                      disabled={busyKey !== null}
                      onClick={() =>
                        void handleOpenEmbeddedTakeover(selectedCabin.name)
                      }
                    >
                      <IconExpand size={13} />
                      全窗接管
                    </button>
                    <button
                      className="hud-btn"
                      title="使用 macOS 原生屏幕共享打开"
                      disabled={busyKey !== null}
                      onClick={() =>
                        void handleOpenSystemScreenSharing(selectedCabin.name)
                      }
                    >
                      <IconExternal size={13} />
                    </button>
                  </div>
                )}
              </section>

              {/* Clean Underline Tabs */}
              <div className="tab-bar">
                <button
                  className={`tab-btn ${tab === "overview" ? "active" : ""}`}
                  onClick={() => setTab("overview")}
                >
                  <IconDisplay size={13} /> 概览
                </button>
                <button
                  className={`tab-btn ${tab === "activity" ? "active" : ""}`}
                  onClick={() => {
                    setTab("activity");
                    void refreshEvents(selectedCabin.name);
                  }}
                >
                  <IconActivity size={13} /> 活动日志
                </button>
                <button
                  className={`tab-btn ${tab === "snapshots" ? "active" : ""}`}
                  onClick={() => setTab("snapshots")}
                >
                  <IconClock size={13} /> 快照 ({selectedCabin.snapshots.length})
                </button>
                <button
                  className={`tab-btn ${tab === "health" ? "active" : ""}`}
                  onClick={() => {
                    setTab("health");
                    if (selectedCabin.running && !guestHealth[selectedCabin.name]) {
                      void handleProbeHealth(selectedCabin.name);
                    }
                  }}
                >
                  <IconShield size={13} /> 环境体检
                </button>
                <button
                  className={`tab-btn ${tab === "terminal" ? "active" : ""}`}
                  onClick={() => setTab("terminal")}
                >
                  <IconTerminal size={13} /> 终端
                </button>
              </div>

              {/* Tab: Overview */}
              {tab === "overview" && (
                <div className="group-card">
                  <div className="group-row">
                    <span className="group-row-label">虚拟实例</span>
                    <span className="group-row-value mono">{selectedCabin.vm_name}</span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">资源配额与磁盘</span>
                    <span className="group-row-value">
                      {selectedCabin.cpu} 核 CPU ·{" "}
                      {(selectedCabin.memory_mb / 1024).toFixed(1)} GB 内存
                      {selectedCabin.size_gb?.trim()
                        ? ` · 磁盘 ${selectedCabin.size_gb} GB`
                        : ""}
                    </span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">内网地址与网络状态</span>
                    <span className="group-row-value">
                      <span className="mono">{selectedCabin.ip ?? "未启动"}</span>
                      {selectedCabin.running && selectedNet && (
                        <span className="group-row-sub" style={{ margin: 0 }}>
                          {selectedNet.summary}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">硬件隔离策略</span>
                    <span className="group-row-value">
                      无窗后台 · {selectedCabin.isolate_audio ? "音频隔离" : "音频共享"} ·{" "}
                      {selectedCabin.isolate_clipboard ? "剪贴板隔离" : "剪贴板共享"}
                    </span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">宿主机 ↔ 舱内共享收件箱</span>
                    <span className="group-row-value">
                      <span className="mono" style={{ fontSize: 12 }}>
                        {selectedCabin.artifacts_dir}
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() => void handleOpenArtifacts(selectedCabin.name)}
                      >
                        在访达中显示
                      </button>
                    </span>
                  </div>
                </div>
              )}

              {/* Tab: Live Activity Audit Log */}
              {tab === "activity" && (
                <div>
                  <div className="section-heading">
                    <h3>通信与操作审计流</h3>
                    <button
                      className="btn btn-sm"
                      onClick={() => void refreshEvents(selectedCabin.name)}
                    >
                      <IconRefresh size={12} /> 刷新
                    </button>
                  </div>
                  <div className="group-card">
                    {events.length === 0 ? (
                      <div className="group-row">
                        <span className="group-row-label">
                          暂无记录。当外部 Agent 通过 MCP 或命令行操作该计算舱时，通信记录会实时出现在这里。
                        </span>
                      </div>
                    ) : (
                      events.map((ev, i) => (
                        <div key={`${ev.ts}-${i}`} className="group-row">
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                              }}
                            >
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
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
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
                      disabled={busyKey !== null || !snapTag.trim()}
                      onClick={() => void handleSnapshot(selectedCabin.name)}
                    >
                      {busyKey === `snap:${selectedCabin.name}` ? "创建中…" : "创建快照"}
                    </button>
                  </div>

                  <div className="group-card">
                    {selectedCabin.snapshots.length === 0 ? (
                      <div className="group-row">
                        <span className="group-row-label">
                          尚无快照。借助 APFS 写时复制，创建与回滚均在秒级完成且几乎不占额外磁盘。
                        </span>
                      </div>
                    ) : (
                      selectedCabin.snapshots.map((s) => (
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
                            onClick={() => void handleRollback(selectedCabin.name, s.tag)}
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
                      {guestHealth[selectedCabin.name]
                        ? ` · macOS ${guestHealth[selectedCabin.name].macos_version}`
                        : ""}
                    </h3>
                    <button
                      className="btn btn-sm"
                      disabled={!selectedCabin.running || busyKey !== null}
                      onClick={() => void handleProbeHealth(selectedCabin.name)}
                    >
                      <IconRefresh size={12} />
                      {busyKey === `health:${selectedCabin.name}`
                        ? "检测中…"
                        : "重新检测"}
                    </button>
                  </div>
                  <div className="group-card">
                    {!selectedCabin.running ? (
                      <div className="group-row">
                        <span className="group-row-label">
                          请先启动计算舱后再检测舱内依赖环境。
                        </span>
                      </div>
                    ) : !guestHealth[selectedCabin.name] ? (
                      <div className="group-row">
                        <span className="group-row-label">正在检测舱内环境…</span>
                      </div>
                    ) : (
                      guestHealth[selectedCabin.name].checks.map((ck) => (
                        <div key={ck.id} className="group-row">
                          <div>
                            <div style={{ fontWeight: 520 }}>{ck.label}</div>
                            {ck.hint && (
                              <div className="group-row-sub mono">{ck.hint}</div>
                            )}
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

              {/* Tab: Integrated Frameless Dark Terminal Console */}
              {tab === "terminal" && (
                <div className="terminal-console">
                  <div className="terminal-header">
                    <span className="mono">
                      admin@{selectedCabin.ip ?? "offline"} · SSH 复用通道
                    </span>
                    {(termLogs[selectedCabin.name]?.length ?? 0) > 0 && (
                      <button
                        className="terminal-clear-btn"
                        onClick={() =>
                          setTermLogs((prev) => ({
                            ...prev,
                            [selectedCabin.name]: [],
                          }))
                        }
                      >
                        清屏
                      </button>
                    )}
                  </div>

                  <div className="terminal-body" ref={termBodyRef}>
                    {(termLogs[selectedCabin.name]?.length ?? 0) === 0 ? (
                      <div className="term-placeholder">
                        {selectedCabin.running
                          ? "输入 Shell 命令并按回车执行，所有输出仅发生在隔离计算舱内。"
                          : "计算舱尚未启动。启动后即可直接通过复用通道执行命令。"}
                      </div>
                    ) : (
                      termLogs[selectedCabin.name].map((entry) => (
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
                        selectedCabin.running
                          ? "例如 sw_vers、curl -I https://www.google.com、ls -la ~"
                          : "请先启动计算舱"
                      }
                      disabled={!selectedCabin.running || busyKey !== null}
                      value={termInput}
                      onChange={(e) => setTermInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && termInput.trim()) {
                          void handleExec(selectedCabin.name);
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
                      disabled={
                        !selectedCabin.running || busyKey !== null || !termInput.trim()
                      }
                      onClick={() => void handleExec(selectedCabin.name)}
                    >
                      {busyKey === `exec:${selectedCabin.name}` ? "运行中" : "⏎ 执行"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* ================= Agent & MCP Ecosystem View ================= */}
        {nav.kind === "mcp" && (
          <>
            <header className="topbar">
              <div className="topbar-title-wrap">
                <h1 className="topbar-title">Agent 与 MCP 接入</h1>
                <div className="topbar-sub">
                  通过标准 MCP 协议向任意 AI Agent 开放隔离计算舱（命令执行 · 快照回滚 · 桌面视觉截屏 · 资源订阅）
                </div>
              </div>
              <div className="topbar-actions">
                <button
                  className="btn btn-primary"
                  disabled={busyKey !== null}
                  onClick={() => void handleTestMcp()}
                >
                  <IconActivity size={13} />
                  {busyKey === "mcp:probe" ? "验证中…" : "验证 MCP 通信"}
                </button>
              </div>
            </header>

            {banner && (
              <div className={`toast ${banner.kind === "err" ? "err" : ""}`}>
                <span>{banner.text}</span>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => setBanner(null)}
                >
                  关闭
                </button>
              </div>
            )}

            <div className="main-body">
              {/* Live MCP Protocol Diagnostics */}
              <div>
                <div className="section-heading">
                  <h3>MCP 服务运行状态</h3>
                  <span className="mono">{cabinBin} mcp</span>
                </div>
                <div className="group-card">
                  <div className="group-row">
                    <span className="group-row-label">通信传输方式</span>
                    <span className="group-row-value mono">
                      JSON-RPC 2.0 over stdio
                    </span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">开放能力</span>
                    <span className="group-row-value">
                      {mcpProbe
                        ? `${mcpProbe.tool_count} 项工具 · ${mcpProbe.resource_count} 项资源 · ${mcpProbe.prompt_count} 套工作流模板`
                        : "16 项工具（含视觉截屏）· 实时状态资源 · 工作流模板"}
                    </span>
                  </div>
                  <div className="group-row">
                    <span className="group-row-label">端到端握手验证</span>
                    <span className="group-row-value">
                      {mcpProbe ? (
                        <span className={`status-label ${mcpProbe.ok ? "ok" : "err"}`}>
                          <span className={`dot ${mcpProbe.ok ? "ok" : "err"}`} />
                          {mcpProbe.ok
                            ? `已通过 · 协议 ${mcpProbe.protocol_version} · ${mcpProbe.latency_ms} ms`
                            : mcpProbe.error ?? "失败"}
                        </span>
                      ) : (
                        <span style={{ color: "var(--ink-tertiary)" }}>
                          点击右上角「验证 MCP 通信」执行真实协议握手
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Detected Local AI Tools with One-Click Auto-Configuration */}
              <div>
                <div className="section-heading">
                  <h3>本机 AI 工具一键接入</h3>
                  <span>自动保留原有配置，原子安全写入</span>
                </div>
                <div className="group-card">
                  {mcpClients.map((client) => (
                    <div key={client.id} className="group-row">
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            fontWeight: 560,
                          }}
                        >
                          <span>{client.name}</span>
                          <span className="caller-tag">{client.category}</span>
                          {!client.installed && (
                            <span
                              style={{
                                fontSize: 11,
                                color: "var(--ink-tertiary)",
                                fontWeight: 400,
                              }}
                            >
                              未检测到安装
                            </span>
                          )}
                        </div>
                        <div className="group-row-sub mono">{client.config_path}</div>
                      </div>
                      <div className="group-row-value">
                        {client.configured && (
                          <span className="status-label ok">
                            <IconCheck size={13} /> 已接入
                          </span>
                        )}
                        <button
                          className={`btn btn-sm ${
                            client.installed && !client.configured ? "btn-primary" : ""
                          }`}
                          disabled={busyKey !== null}
                          onClick={() => void handleToggleMcpClient(client)}
                        >
                          {busyKey === `mcp:${client.id}`
                            ? "写入中…"
                            : client.configured
                              ? "移除配置"
                              : "一键接入"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Generic MCP JSON for any other client */}
              <div>
                <div className="section-heading">
                  <h3>其他 MCP 客户端通用配置</h3>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(genericMcpSnippet);
                      flash("ok", "已复制通用 MCP JSON 配置");
                    }}
                  >
                    <IconCopy size={12} /> 复制 JSON
                  </button>
                </div>
                <pre className="code-block">{genericMcpSnippet}</pre>
              </div>
            </div>
          </>
        )}

        {/* ================= Host Environment View ================= */}
        {nav.kind === "env" && (
          <>
            <header className="topbar">
              <div className="topbar-title-wrap">
                <h1 className="topbar-title">宿主机运行环境</h1>
                <div className="topbar-sub">
                  虚拟化底座、可用黄金镜像与宿主机硬件依赖
                </div>
              </div>
              <div className="topbar-actions">
                <button
                  className="btn"
                  disabled={busyKey !== null}
                  onClick={() => void refresh()}
                >
                  <IconRefresh size={13} /> 重新检测
                </button>
              </div>
            </header>

            <div className="main-body">
              {data ? (
                <>
                  <div className="group-card">
                    <div className="group-row">
                      <span className="group-row-label">硬件架构与内存</span>
                      <span className="group-row-value">
                        {data.doctor.host_arch} · {data.doctor.host_memory_gb ?? "?"} GB
                      </span>
                    </div>
                    <div className="group-row">
                      <span className="group-row-label">虚拟化引擎</span>
                      <span className="group-row-value mono">
                        Tart {data.doctor.tart_version ?? "未安装"}
                      </span>
                    </div>
                    <div className="group-row">
                      <span className="group-row-label">可用底座镜像</span>
                      <span className="group-row-value mono">
                        {data.doctor.available_bases.join(", ") || "无"}
                      </span>
                    </div>
                    <div className="group-row">
                      <span className="group-row-label">数据存储目录</span>
                      <span className="group-row-value mono">
                        {data.doctor.cabin_home}
                      </span>
                    </div>
                  </div>

                  <div>
                    <div className="section-heading">
                      <h3>宿主机依赖检查</h3>
                      <span>
                        {envOkCount} / {envTotal} 项就绪
                      </span>
                    </div>
                    <div className="group-card">
                      {data.doctor.checks.map((ck) => (
                        <div key={ck.id} className="group-row">
                          <div>
                            <div style={{ fontWeight: 520 }}>{ck.label}</div>
                            {ck.hint && (
                              <div className="group-row-sub mono">{ck.hint}</div>
                            )}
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
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="empty-stage">
                  <p>{loading ? "正在加载宿主机状态…" : "未能读取宿主机信息"}</p>
                </div>
              )}
            </div>
          </>
        )}

        {nav.kind === "cabin" && !selectedCabin && (
          <div className="empty-stage">
            <h2>创建一个隔离计算舱</h2>
            <p>
              每个计算舱拥有独立的 macOS 系统、虚拟声卡与自动化权限，键鼠与剪贴板与宿主机彻底隔离。
            </p>
            <button
              className="btn btn-primary"
              onClick={() => setShowCreate(true)}
            >
              <IconPlus size={14} /> 新建计算舱
            </button>
          </div>
        )}
      </main>

      {/* ================= Full-Window Embedded Takeover ================= */}
      {takeover && (
        <div className="takeover-shell">
          <div className="takeover-bar">
            <div className="takeover-info">
              <span className="dot ok" />
              <strong>{takeover.cabin}</strong>
              <span className="mono" style={{ opacity: 0.6 }}>
                {takeover.session.ip}
              </span>
              <span style={{ opacity: 0.65 }}>
                {takeover.viewOnly ? "仅观看" : "键鼠已接管"}
              </span>
            </div>
            <div className="takeover-actions">
              <button
                className={`takeover-btn ${!takeover.viewOnly ? "active" : ""}`}
                onClick={() =>
                  setTakeover((prev) =>
                    prev ? { ...prev, viewOnly: !prev.viewOnly } : null
                  )
                }
              >
                {takeover.viewOnly ? "切为键鼠接管" : "切为仅观看"}
              </button>
              <button
                className="takeover-btn"
                onClick={() => void handleOpenSystemScreenSharing(takeover.cabin)}
              >
                <IconExternal size={13} /> 系统屏幕共享
              </button>
              <button
                className="takeover-btn"
                onClick={() => void handleCloseTakeover()}
              >
                退出接管
              </button>
            </div>
          </div>
          <div className="takeover-stage">
            <LiveDesktop
              session={takeover.session}
              viewOnly={takeover.viewOnly}
            />
          </div>
        </div>
      )}

      {/* ================= Create Cabin Sheet ================= */}
      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>新建隔离计算舱</h2>
              <p>基于 APFS 写时复制秒级克隆，默认 1440×900 与硬件全隔离</p>
            </div>
            <div className="modal-body">
              <div className="field">
                <label>名称</label>
                <input
                  className="input"
                  placeholder="例如 flyagent-dev 或 traybox-qa"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </div>

              <div className="field-grid">
                <div className="field">
                  <label>配方</label>
                  <select
                    className="input"
                    value={newBlueprint}
                    onChange={(e) => setNewBlueprint(e.target.value)}
                  >
                    {(data?.blueprints ?? []).map((bp) => (
                      <option key={bp.id} value={bp.id}>
                        {bp.id}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>底座镜像（留空自动匹配）</label>
                  <select
                    className="input"
                    value={newBase}
                    onChange={(e) => setNewBase(e.target.value)}
                  >
                    <option value="">自动匹配推荐底座</option>
                    {(data?.doctor.available_bases ?? []).map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-grid">
                <div className="field">
                  <label>CPU 核数</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={8}
                    value={newCpu}
                    onChange={(e) => setNewCpu(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>内存 (MB)</label>
                  <input
                    className="input"
                    type="number"
                    min={2048}
                    step={1024}
                    value={newMem}
                    onChange={(e) => setNewMem(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label>关联项目（可选）</label>
                <input
                  className="input"
                  placeholder="例如 chatfly / flyagent"
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                />
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isoAudio}
                  onChange={(e) => setIsoAudio(e.target.checked)}
                />
                隔离音频（舱内声音与虚拟声卡不干扰宿主机）
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isoClipboard}
                  onChange={(e) => setIsoClipboard(e.target.checked)}
                />
                隔离剪贴板（舱内复制粘贴不污染宿主机剪贴板）
              </label>
            </div>

            <div className="modal-foot">
              <button className="btn" onClick={() => setShowCreate(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={busyKey !== null || !newName.trim()}
                onClick={() => void handleCreateSubmit()}
              >
                {busyKey === "create" ? "克隆创建中…" : "创建计算舱"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
