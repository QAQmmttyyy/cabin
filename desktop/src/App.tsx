import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IconPlus } from "./Icons";
import { AgentMcpView } from "./components/AgentMcpView";
import {
  CabinWorkspace,
  type InspectorTab,
  type TerminalEntry,
} from "./components/CabinWorkspace";
import { ConfirmSheet, type ConfirmDialogState } from "./components/ConfirmSheet";
import {
  CreateCabinModal,
  type CreateCabinFormValues,
} from "./components/CreateCabinModal";
import { HostEnvView } from "./components/HostEnvView";
import { Sidebar, type NavMode } from "./components/Sidebar";
import { TakeoverOverlay } from "./components/TakeoverOverlay";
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
  const [termLogs, setTermLogs] = useState<Record<string, TerminalEntry[]>>({});

  const [mcpClients, setMcpClients] = useState<McpClientStatus[]>([]);
  const [mcpProbe, setMcpProbe] = useState<McpProbeResult | null>(null);

  const [takeover, setTakeover] = useState<{
    cabin: string;
    session: EmbeddedVncSession;
    viewOnly: boolean;
  } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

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

  // 选中「活动日志」时每 4 秒静默自动刷新，让外部 Agent 的 MCP 调用实时呈现
  useEffect(() => {
    if (!selectedCabin || tab !== "activity") return;
    void refreshEvents(selectedCabin.name);
    const id = window.setInterval(() => void refreshEvents(selectedCabin.name), 4000);
    return () => window.clearInterval(id);
  }, [selectedCabin?.name, tab]);

  useEffect(() => {
    if (nav.kind === "mcp") {
      void refreshMcpClients();
    }
  }, [nav.kind]);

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

  async function runStart(cabin: CabinStatus, autoSwitch: boolean) {
    const res = await withBusy(`start:${cabin.name}`, () =>
      invoke<CabinStatus>("start_cabin", { name: cabin.name, autoSwitch })
    );
    if (res) {
      flash("ok", `${cabin.name} 已在后台就绪（${res.ip ?? "已连接"}）`);
      await refresh(true);
      await handleCaptureThumb(cabin.name, true);
    }
  }

  function requestStart(cabin: CabinStatus) {
    const runningOther = data?.cabins.find((c) => c.running && c.name !== cabin.name);
    if (activeCount >= maxActive && runningOther) {
      setConfirmDialog({
        title: `切换到计算舱 "${cabin.name}"`,
        description: `当前宿主机活跃配额已满（${activeCount}/${maxActive}），需要先停止正在运行的计算舱。`,
        detail: `将优雅停止 "${runningOther.name}"（保留其全部文件与快照），然后静默启动 "${cabin.name}"。`,
        confirmLabel: "停止旧舱并启动",
        onConfirm: () => void runStart(cabin, true),
      });
      return;
    }
    void runStart(cabin, activeCount >= maxActive);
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
      flash("ok", `${cabin.name} 已停止并释放宿主机内存`);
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
    const res = await withBusy(`health:${name}`, () =>
      invoke<GuestHealth>("probe_guest_health", { name })
    );
    if (res) {
      setGuestHealth((prev) => ({ ...prev, [name]: res }));
    }
  }

  async function handleCreateSnapshot(name: string, tag: string, note: string) {
    const res = await withBusy(`snap:${name}`, () =>
      invoke("snapshot_cabin", { name, tag, note: note || null })
    );
    if (res) {
      flash("ok", `已创建快照 ${tag}`);
      await refresh(true);
    }
  }

  function requestRollback(name: string, tag: string) {
    setConfirmDialog({
      title: `回滚计算舱 "${name}"`,
      description: `将把磁盘与系统状态还原至快照 "${tag}"。`,
      detail: "快照之后在舱内未提交或未导出到收件箱的改动将被覆盖；若舱正在运行，会自动短停并完成原子切换。",
      confirmLabel: "确认回滚",
      danger: true,
      onConfirm: () => {
        void (async () => {
          const res = await withBusy(`rb:${name}:${tag}`, () =>
            invoke<CabinStatus>("rollback_cabin", { name, tag })
          );
          if (res) {
            flash("ok", `已回滚至快照 ${tag}`);
            await refresh(true);
          }
        })();
      },
    });
  }

  function requestDelete(cabin: CabinStatus) {
    const snapHint =
      cabin.snapshots.length > 0
        ? `将同时永久删除 ${cabin.snapshots.length} 个关联快照（宿主机收件箱目录不会被删除）。`
        : "该计算舱磁盘镜像将被永久移除（宿主机收件箱目录不会被删除）。";
    setConfirmDialog({
      title: `删除计算舱 "${cabin.name}"`,
      description: "此操作不可撤销，请确认重要产物已移入收件箱。",
      detail: snapHint,
      confirmLabel: "永久删除",
      danger: true,
      onConfirm: () => {
        void (async () => {
          const res = await withBusy(`del:${cabin.name}`, () =>
            invoke("delete_cabin", { name: cabin.name })
          );
          if (res !== null) {
            flash("ok", `已删除 ${cabin.name}`);
            await refresh(true);
          }
        })();
      },
    });
  }

  async function handleExec(name: string, cmd: string) {
    const out = await withBusy(`exec:${name}`, () =>
      invoke<ExecOutput>("exec_cabin_command", {
        name,
        command: cmd,
        forwardAgent: false,
      })
    );
    if (out) {
      setTermLogs((prev) => ({
        ...prev,
        [name]: [...(prev[name] ?? []), { id: Date.now(), command: cmd, output: out }],
      }));
    }
  }

  async function handleCreateSubmit(values: CreateCabinFormValues) {
    const res = await withBusy("create", () =>
      invoke<CabinStatus>("create_cabin", { req: values })
    );
    if (res) {
      setShowCreate(false);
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
  const envOkCount = data?.doctor.checks.filter((c) => c.status === "ok").length ?? 0;
  const envTotal = data?.doctor.checks.length ?? 0;
  const configuredClientsCount = mcpClients.filter((c) => c.configured).length;
  const runningOtherName =
    data?.cabins.find((c) => c.running && c.name !== selectedCabin?.name)?.name ?? null;

  return (
    <div className="app-shell">
      <Sidebar
        cabins={data?.cabins ?? []}
        nav={nav}
        busy={busyKey !== null}
        configuredClientsCount={configuredClientsCount}
        envOkCount={envOkCount}
        envTotal={envTotal}
        activeCount={activeCount}
        maxActive={maxActive}
        hostMemoryGb={data?.doctor.host_memory_gb}
        diskFreeGb={data?.doctor.disk_free_gb}
        onSelectNav={(next) => {
          setNav(next);
          if (next.kind === "cabin") setTab("overview");
        }}
        onRefresh={() => void refresh()}
        onOpenCreate={() => setShowCreate(true)}
      />

      <main className="main">
        {nav.kind === "cabin" && selectedCabin && (
          <CabinWorkspace
            cabin={selectedCabin}
            tab={tab}
            busyKey={busyKey}
            banner={banner}
            activeCount={activeCount}
            maxActive={maxActive}
            runningOtherName={runningOtherName}
            thumbUrl={thumbs[selectedCabin.name]}
            liveSession={liveTiles[selectedCabin.name]}
            networkState={networkStates[selectedCabin.name]}
            guestHealth={guestHealth[selectedCabin.name]}
            events={events}
            termEntries={termLogs[selectedCabin.name] ?? []}
            onTabChange={(nextTab) => {
              setTab(nextTab);
              if (nextTab === "activity") {
                void refreshEvents(selectedCabin.name);
              } else if (
                nextTab === "health" &&
                selectedCabin.running &&
                !guestHealth[selectedCabin.name]
              ) {
                void handleProbeHealth(selectedCabin.name);
              }
            }}
            onDismissBanner={() => setBanner(null)}
            onStart={() => requestStart(selectedCabin)}
            onStop={() => void handleStop(selectedCabin)}
            onOpenTakeover={() => void handleOpenEmbeddedTakeover(selectedCabin.name)}
            onToggleLiveTile={() => void handleToggleLiveTile(selectedCabin.name)}
            onCaptureThumb={() => void handleCaptureThumb(selectedCabin.name)}
            onOpenSystemScreenSharing={() =>
              void handleOpenSystemScreenSharing(selectedCabin.name)
            }
            onOpenArtifacts={() => void handleOpenArtifacts(selectedCabin.name)}
            onDelete={() => requestDelete(selectedCabin)}
            onHealNetwork={() => void handleHealNetwork(selectedCabin.name)}
            onRefreshEvents={() => void refreshEvents(selectedCabin.name)}
            onCreateSnapshot={(tag, note) =>
              void handleCreateSnapshot(selectedCabin.name, tag, note)
            }
            onRollbackSnapshot={(tag) => requestRollback(selectedCabin.name, tag)}
            onProbeHealth={() => void handleProbeHealth(selectedCabin.name)}
            onExecCommand={(cmd) => void handleExec(selectedCabin.name, cmd)}
            onClearTerminal={() =>
              setTermLogs((prev) => ({ ...prev, [selectedCabin.name]: [] }))
            }
          />
        )}

        {nav.kind === "mcp" && (
          <AgentMcpView
            cabinBin={data?.cabin_bin ?? "cabin"}
            clients={mcpClients}
            probe={mcpProbe}
            busyKey={busyKey}
            banner={banner}
            onDismissBanner={() => setBanner(null)}
            onTestMcp={() => void handleTestMcp()}
            onToggleClient={(client) => void handleToggleMcpClient(client)}
            onCopyJson={(json) => {
              void navigator.clipboard.writeText(json);
              flash("ok", "已复制通用 MCP JSON 配置");
            }}
          />
        )}

        {nav.kind === "env" && (
          <HostEnvView
            doctor={data?.doctor ?? null}
            loading={loading}
            busy={busyKey !== null}
            onRefresh={() => void refresh()}
          />
        )}

        {nav.kind === "cabin" && !selectedCabin && (
          <div className="empty-stage">
            <h2>创建一个隔离计算舱</h2>
            <p>
              每个计算舱拥有独立的 macOS 系统、虚拟声卡与自动化权限，键鼠与剪贴板与宿主机彻底隔离。
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <button
                className="btn btn-primary"
                onClick={() => setShowCreate(true)}
              >
                <IconPlus size={14} /> 新建计算舱
              </button>
              <button
                className="btn"
                onClick={() => setNav({ kind: "env" })}
              >
                查看宿主机环境
              </button>
            </div>
          </div>
        )}
      </main>

      {takeover && (
        <TakeoverOverlay
          cabin={takeover.cabin}
          session={takeover.session}
          viewOnly={takeover.viewOnly}
          onToggleViewOnly={() =>
            setTakeover((prev) => (prev ? { ...prev, viewOnly: !prev.viewOnly } : null))
          }
          onOpenSystemScreenSharing={() =>
            void handleOpenSystemScreenSharing(takeover.cabin)
          }
          onClose={() => void handleCloseTakeover()}
        />
      )}

      <CreateCabinModal
        open={showCreate}
        blueprints={data?.blueprints ?? []}
        availableBases={data?.doctor.available_bases ?? []}
        existingNames={(data?.cabins ?? []).map((c) => c.name)}
        busy={busyKey === "create"}
        onClose={() => setShowCreate(false)}
        onSubmit={(values) => void handleCreateSubmit(values)}
      />

      <ConfirmSheet
        dialog={confirmDialog}
        busy={busyKey !== null}
        onClose={() => setConfirmDialog(null)}
      />
    </div>
  );
}
