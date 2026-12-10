import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { OnboardingView } from "./components/OnboardingView";
import { Sidebar, type NavMode } from "./components/Sidebar";
import { TakeoverOverlay } from "./components/TakeoverOverlay";
import type {
  BootstrapReport,
  CabinEvent,
  CabinStatus,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  McpClientStatus,
  McpProbeResult,
  NetworkState,
  OverviewPayload,
  SkillTargetStatus,
} from "./types";

export function App() {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [nav, setNav] = useState<NavMode>({ kind: "cabin", name: "" });
  const [tab, setTab] = useState<InspectorTab>("overview");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  );
  const [showCreate, setShowCreate] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(
    null
  );

  // 实时预览与全窗接管
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [liveTiles, setLiveTiles] = useState<Record<string, EmbeddedVncSession>>({});
  const [takeover, setTakeover] = useState<{
    cabin: string;
    session: EmbeddedVncSession;
    viewOnly: boolean;
  } | null>(null);

  // 网络、体检、审计流、交互式终端（含 cwd 目录记忆）、MCP & Skill & 初装自举
  const [networkStates, setNetworkStates] = useState<Record<string, NetworkState>>({});
  const [guestHealth, setGuestHealth] = useState<Record<string, GuestHealth>>({});
  const [events, setEvents] = useState<CabinEvent[]>([]);
  const [termLogs, setTermLogs] = useState<Record<string, TerminalEntry[]>>({});
  const [termCwds, setTermCwds] = useState<Record<string, string>>({});
  const [mcpClients, setMcpClients] = useState<McpClientStatus[]>([]);
  const [skillTargets, setSkillTargets] = useState<SkillTargetStatus[]>([]);
  const [mcpProbe, setMcpProbe] = useState<McpProbeResult | null>(null);
  const [bootstrapReport, setBootstrapReport] = useState<BootstrapReport | null>(
    null
  );

  const pollLock = useRef(false);

  const notify = useCallback((kind: "ok" | "err", text: string) => {
    setBanner({ kind, text });
  }, []);

  useEffect(() => {
    if (!banner || banner.kind === "err") return;
    const t = window.setTimeout(() => setBanner(null), 4500);
    return () => window.clearTimeout(t);
  }, [banner]);

  const loadMcpAndSkills = useCallback(async () => {
    try {
      const [clients, skills] = await Promise.all([
        invoke<McpClientStatus[]>("detect_mcp_clients"),
        invoke<SkillTargetStatus[]>("detect_skill_targets"),
      ]);
      setMcpClients(clients);
      setSkillTargets(skills);
    } catch {
      // 忽略次要探测异常
    }
  }, []);

  const loadEvents = useCallback(async (cabinName?: string) => {
    try {
      const list = await invoke<CabinEvent[]>("list_cabin_events", {
        cabin: cabinName || null,
        limit: 40,
      });
      setEvents(list);
    } catch {
      // 忽略
    }
  }, []);

  const loadNetworkState = useCallback(async (cabinName: string) => {
    try {
      const state = await invoke<NetworkState>("get_cabin_network", {
        name: cabinName,
      });
      setNetworkStates((prev) => ({ ...prev, [cabinName]: state }));
    } catch {
      // 忽略
    }
  }, []);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await invoke<OverviewPayload>("get_overview");
        setOverview(data);
        setNav((prev) => {
          if (prev.kind !== "cabin") return prev;
          if (prev.name && data.cabins.some((c) => c.name === prev.name)) {
            return prev;
          }
          if (data.cabins.length > 0) {
            return { kind: "cabin", name: data.cabins[0].name };
          }
          return { kind: "cabin", name: "" };
        });
        for (const c of data.cabins) {
          invoke<string | null>("read_cached_thumb", { name: c.name })
            .then((url) => {
              if (url) setThumbs((p) => ({ ...p, [c.name]: url }));
            })
            .catch(() => {});
          if (c.running) {
            void loadNetworkState(c.name);
          }
        }
      } catch (e) {
        notify("err", String(e));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [notify, loadNetworkState]
  );

  useEffect(() => {
    void loadOverview();
    void loadMcpAndSkills();
  }, [loadOverview, loadMcpAndSkills]);

  const activeCabin: CabinStatus | null =
    nav.kind === "cabin"
      ? overview?.cabins.find((c) => c.name === nav.name) ?? null
      : null;

  // 后台刷新当前运行舱缩略图与网络状态
  useEffect(() => {
    if (!activeCabin || !activeCabin.running) return;
    if (takeover?.cabin === activeCabin.name || liveTiles[activeCabin.name]) return;

    let cancelled = false;
    const capture = async () => {
      if (pollLock.current || cancelled) return;
      pollLock.current = true;
      try {
        const url = await invoke<string>("capture_cabin_thumb", {
          name: activeCabin.name,
        });
        if (!cancelled) {
          setThumbs((p) => ({ ...p, [activeCabin.name]: url }));
        }
      } catch {
        // 静默重试
      } finally {
        pollLock.current = false;
      }
    };
    void capture();
    const timer = window.setInterval(capture, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeCabin?.name, activeCabin?.running, takeover?.cabin, liveTiles]);

  // 切换 Tab 时按需加载体检/审计流
  useEffect(() => {
    if (!activeCabin) return;
    if (tab === "activity") {
      void loadEvents(activeCabin.name);
      const t = window.setInterval(() => void loadEvents(activeCabin.name), 4000);
      return () => window.clearInterval(t);
    }
    if (tab === "health" && activeCabin.running && !guestHealth[activeCabin.name]) {
      void probeGuest(activeCabin.name);
    }
  }, [tab, activeCabin?.name, activeCabin?.running]);

  useEffect(() => {
    if (nav.kind === "mcp") {
      void loadMcpAndSkills();
    }
  }, [nav.kind, loadMcpAndSkills]);

  async function runAction(key: string, fn: () => Promise<void>) {
    setBusyKey(key);
    setBanner(null);
    try {
      await fn();
      await loadOverview(true);
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function probeGuest(name: string) {
    setBusyKey(`health-${name}`);
    try {
      const res = await invoke<GuestHealth>("probe_guest_health", { name });
      setGuestHealth((prev) => ({ ...prev, [name]: res }));
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleOpenTakeover(name: string) {
    setBusyKey(`vnc-${name}`);
    setBanner(null);
    try {
      const session = await invoke<EmbeddedVncSession>("open_embedded_vnc", { name });
      setTakeover({ cabin: name, session, viewOnly: false });
    } catch (e) {
      notify("err", `连接计算舱桌面失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleLiveTile(name: string) {
    if (liveTiles[name]) {
      setLiveTiles((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
      await invoke("close_embedded_vnc", { name }).catch(() => {});
      return;
    }
    setBusyKey(`tile-${name}`);
    try {
      const session = await invoke<EmbeddedVncSession>("open_embedded_vnc", { name });
      setLiveTiles((prev) => ({ ...prev, [name]: session }));
    } catch (e) {
      notify("err", `开启实时画面失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCloseTakeover() {
    if (!takeover) return;
    const target = takeover.cabin;
    setTakeover(null);
    if (!liveTiles[target]) {
      await invoke("close_embedded_vnc", { name: target }).catch(() => {});
    }
  }

  async function handleHealNetwork(name: string) {
    setBusyKey(`net-${name}`);
    try {
      const state = await invoke<NetworkState>("heal_cabin_network", { name });
      setNetworkStates((prev) => ({ ...prev, [name]: state }));
      notify(state.online ? "ok" : "err", state.summary);
      if (tab === "activity") void loadEvents(name);
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStartCabin(cabin: CabinStatus) {
    const runningOther = overview?.cabins.find(
      (c) => c.running && c.name !== cabin.name
    );
    const needSwitch = activeCount >= maxActive && !!runningOther;

    const doStart = () =>
      runAction(`start-${cabin.name}`, async () => {
        await invoke("start_cabin", {
          name: cabin.name,
          autoSwitch: needSwitch,
        });
        notify("ok", `计算舱 "${cabin.name}" 已就绪`);
        void loadNetworkState(cabin.name);
        if (tab === "activity") void loadEvents(cabin.name);
      });

    if (needSwitch && runningOther) {
      setConfirmDialog({
        title: `切换到计算舱 "${cabin.name}"`,
        description: `当前宿主机活跃配额已满（${activeCount}/${maxActive}），需要先停止正在运行的计算舱。`,
        detail: `将优雅停止 "${runningOther.name}"（完整保留其文件与快照），随后静默启动 "${cabin.name}"。`,
        confirmLabel: "停止旧舱并启动",
        onConfirm: () => {
          setConfirmDialog(null);
          void doStart();
        },
      });
      return;
    }

    await doStart();
  }

  async function handleCreateSubmit(values: CreateCabinFormValues) {
    await runAction("create", async () => {
      await invoke("create_cabin", {
        req: {
          name: values.name,
          blueprint: values.blueprint,
          base_image: values.baseImage || null,
          cpu: values.cpu,
          memory_mb: values.memoryMb,
          project: values.project || null,
          isolate_audio: values.isolateAudio,
          isolate_clipboard: values.isolateClipboard,
        },
      });
      setShowCreate(false);
      setNav({ kind: "cabin", name: values.name });
      setTab("overview");
      notify("ok", `已创建计算舱 "${values.name}"`);
    });
  }

  async function handleExecCommand(cabinName: string, cmd: string) {
    const currentCwd = termCwds[cabinName] || "~";
    setBusyKey(`exec-${cabinName}`);
    try {
      const out = await invoke<ExecOutput>("exec_cabin_command", {
        name: cabinName,
        command: cmd,
        cwd: currentCwd,
        forwardAgent: false,
      });
      if (out.cwd) {
        setTermCwds((prev) => ({ ...prev, [cabinName]: out.cwd! }));
      }
      setTermLogs((prev) => ({
        ...prev,
        [cabinName]: [
          ...(prev[cabinName] || []),
          { id: Date.now(), cwd: currentCwd, command: cmd, output: out },
        ],
      }));
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleMcpClient(client: McpClientStatus) {
    setBusyKey(`mcp-cfg-${client.id}`);
    try {
      const updated = await invoke<McpClientStatus>("configure_mcp_client", {
        clientId: client.id,
        enable: !client.configured,
      });
      setMcpClients((prev) =>
        prev.map((c) => (c.id === updated.id ? updated : c))
      );
      notify(
        "ok",
        updated.configured
          ? `已为 ${updated.name} 写入 Cabin MCP 配置`
          : `已从 ${updated.name} 移除 Cabin MCP 配置`
      );
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleInstallSkill(targetId: string) {
    setBusyKey(`skill-${targetId}`);
    try {
      const updated = await invoke<SkillTargetStatus[]>("install_cabin_skill", {
        targetId,
      });
      setSkillTargets(updated);
      notify(
        "ok",
        targetId === "all"
          ? "已将最新 Cabin Skill 安装到全部 Agent 目录"
          : "已更新目标目录的 Cabin Skill"
      );
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCopySkillMarkdown() {
    try {
      const md = await invoke<string>("get_skill_markdown");
      await navigator.clipboard.writeText(md);
      notify("ok", "已复制完整 SKILL.md 原文");
    } catch (e) {
      notify("err", String(e));
    }
  }

  async function handleBootstrapHost() {
    setBusyKey("bootstrap");
    try {
      const report = await invoke<BootstrapReport>("bootstrap_host_env");
      setBootstrapReport(report);
      await Promise.all([loadOverview(true), loadMcpAndSkills()]);
      notify(
        report.ok ? "ok" : "err",
        report.ok
          ? "本机环境初始化完成（目录、免密密钥与通用 Skill 均已就绪）"
          : "部分初始化步骤需要关注，请查看下方详情"
      );
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTestMcp() {
    setBusyKey("mcp-test");
    try {
      const res = await invoke<McpProbeResult>("test_mcp_server");
      setMcpProbe(res);
      notify(
        res.ok ? "ok" : "err",
        res.ok
          ? `MCP 通信正常（${res.protocol_version} · ${res.tool_count} 工具 · ${res.latency_ms}ms）`
          : res.error || "MCP 验证失败"
      );
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(() => notify("ok", label));
  };

  const activeCount = overview?.cabins.filter((c) => c.running).length ?? 0;
  const maxActive = overview?.doctor.max_active_cabins ?? 1;
  const envOkCount =
    overview?.doctor.checks.filter((c) => c.status === "ok").length ?? 0;
  const envTotal = overview?.doctor.checks.length ?? 0;
  const configuredClientsCount = mcpClients.filter((c) => c.configured).length;
  const skillInstalledCount = skillTargets.filter((s) => s.installed).length;
  const cabinBin = overview?.cabin_bin || "cabin";

  return (
    <div className="app-shell">
      <Sidebar
        cabins={overview?.cabins ?? []}
        nav={nav}
        busy={busyKey !== null || loading}
        configuredClientsCount={configuredClientsCount}
        envOkCount={envOkCount}
        envTotal={envTotal}
        activeCount={activeCount}
        maxActive={maxActive}
        hostMemoryGb={overview?.doctor.host_memory_gb}
        diskFreeGb={overview?.doctor.disk_free_gb}
        onSelectNav={(next) => {
          setNav(next);
          if (next.kind === "cabin") setTab("overview");
        }}
        onRefresh={() => {
          void loadOverview();
          void loadMcpAndSkills();
        }}
        onOpenCreate={() => setShowCreate(true)}
      />

      <main className="main">
        {nav.kind === "cabin" && activeCabin && (
          <CabinWorkspace
            cabin={activeCabin}
            tab={tab}
            busyKey={busyKey}
            banner={banner}
            activeCount={activeCount}
            maxActive={maxActive}
            runningOtherName={
              overview?.cabins.find(
                (c) => c.running && c.name !== activeCabin.name
              )?.name
            }
            thumbUrl={thumbs[activeCabin.name]}
            liveTile={liveTiles[activeCabin.name]}
            networkState={networkStates[activeCabin.name]}
            guestHealth={guestHealth[activeCabin.name]}
            events={events}
            termCwd={termCwds[activeCabin.name] || "~"}
            termEntries={termLogs[activeCabin.name] || []}
            onTabChange={setTab}
            onDismissBanner={() => setBanner(null)}
            onStart={() => void handleStartCabin(activeCabin)}
            onStop={() =>
              void runAction(`stop-${activeCabin.name}`, async () => {
                if (liveTiles[activeCabin.name]) {
                  await handleToggleLiveTile(activeCabin.name);
                }
                await invoke("stop_cabin", { name: activeCabin.name });
                notify("ok", `计算舱 "${activeCabin.name}" 已停止`);
                if (tab === "activity") void loadEvents(activeCabin.name);
              })
            }
            onOpenTakeover={() => void handleOpenTakeover(activeCabin.name)}
            onToggleLiveTile={() => void handleToggleLiveTile(activeCabin.name)}
            onCaptureThumb={() =>
              void invoke<string>("capture_cabin_thumb", {
                name: activeCabin.name,
              })
                .then((u) => setThumbs((p) => ({ ...p, [activeCabin.name]: u })))
                .catch((e) => notify("err", String(e)))
            }
            onOpenSystemScreenSharing={() =>
              void invoke("open_cabin_desktop", { name: activeCabin.name }).catch(
                (e) => notify("err", String(e))
              )
            }
            onOpenSshTerminal={() =>
              void invoke("open_ssh_terminal", { name: activeCabin.name })
                .then(() => notify("ok", "已在系统 Terminal 中打开交互式 SSH 会话"))
                .catch((e) => notify("err", String(e)))
            }
            onOpenArtifacts={() =>
              void invoke("open_artifacts_folder", {
                name: activeCabin.name,
              }).catch((e) => notify("err", String(e)))
            }
            onDelete={() =>
              setConfirmDialog({
                title: `删除计算舱 "${activeCabin.name}"`,
                description: "此操作不可撤销，请确认重要产物已移入共享收件箱。",
                detail:
                  activeCabin.snapshots.length > 0
                    ? `将同时永久删除 ${activeCabin.snapshots.length} 个关联快照（宿主机收件箱目录不会被删除）。`
                    : "将永久删除该虚拟实例（宿主机收件箱目录不会被删除）。",
                confirmLabel: "永久删除",
                danger: true,
                onConfirm: () => {
                  const target = activeCabin.name;
                  setConfirmDialog(null);
                  void runAction(`del-${target}`, async () => {
                    await invoke("delete_cabin", { name: target });
                    notify("ok", `已删除计算舱 "${target}"`);
                  });
                },
              })
            }
            onHealNetwork={() => void handleHealNetwork(activeCabin.name)}
            onRefreshEvents={() => void loadEvents(activeCabin.name)}
            onCreateSnapshot={(tag, note) =>
              void runAction(`snap-${activeCabin.name}`, async () => {
                await invoke("snapshot_cabin", {
                  name: activeCabin.name,
                  tag,
                  note: note || null,
                });
                notify("ok", `已创建快照 "${tag}"`);
              })
            }
            onRollbackSnapshot={(tag) =>
              setConfirmDialog({
                title: `回滚到快照 "${tag}"`,
                description: `计算舱 "${activeCabin.name}" 当前磁盘状态将被替换为快照 "${tag}" 时的状态。`,
                detail: "Cabin 采用先克隆校验再切换机制，不会破坏该快照本身。",
                confirmLabel: "确认回滚",
                danger: true,
                onConfirm: () => {
                  const target = activeCabin.name;
                  setConfirmDialog(null);
                  void runAction(`rb-${tag}`, async () => {
                    await invoke("rollback_cabin", { name: target, tag });
                    notify("ok", `已回滚到快照 "${tag}"`);
                  });
                },
              })
            }
            onProbeHealth={() => void probeGuest(activeCabin.name)}
            onExecCommand={(cmd) => void handleExecCommand(activeCabin.name, cmd)}
            onClearTerminal={() =>
              setTermLogs((prev) => ({ ...prev, [activeCabin.name]: [] }))
            }
            onCopyText={copyText}
          />
        )}

        {nav.kind === "cabin" && !activeCabin && !loading && (
          <OnboardingView
            doctor={overview?.doctor}
            configuredClientsCount={configuredClientsCount}
            skillInstalledCount={skillInstalledCount}
            bootstrapping={busyKey === "bootstrap"}
            onBootstrap={() => void handleBootstrapHost()}
            onOpenCreate={() => setShowCreate(true)}
            onOpenMcp={() => setNav({ kind: "mcp" })}
            onOpenEnv={() => setNav({ kind: "env" })}
          />
        )}

        {nav.kind === "mcp" && (
          <AgentMcpView
            cabinBin={cabinBin}
            clients={mcpClients}
            skillTargets={skillTargets}
            probe={mcpProbe}
            busyKey={busyKey}
            banner={banner}
            onDismissBanner={() => setBanner(null)}
            onTestMcp={() => void handleTestMcp()}
            onToggleClient={(c) => void handleToggleMcpClient(c)}
            onInstallSkill={(id) => void handleInstallSkill(id)}
            onCopyText={copyText}
            onCopySkillMarkdown={() => void handleCopySkillMarkdown()}
          />
        )}

        {nav.kind === "env" && (
          <HostEnvView
            doctor={overview?.doctor}
            bootstrapReport={bootstrapReport}
            loading={loading}
            busy={busyKey !== null}
            bootstrapping={busyKey === "bootstrap"}
            onRefresh={() => void loadOverview()}
            onBootstrap={() => void handleBootstrapHost()}
            onCopyHint={(text) => copyText(text, "已复制修复建议")}
          />
        )}
      </main>

      <CreateCabinModal
        open={showCreate}
        blueprints={overview?.blueprints ?? []}
        availableBases={overview?.doctor.available_bases ?? []}
        existingNames={overview?.cabins.map((c) => c.name) ?? []}
        submitting={busyKey === "create"}
        onClose={() => setShowCreate(false)}
        onSubmit={(v) => void handleCreateSubmit(v)}
      />

      <ConfirmSheet
        dialog={confirmDialog}
        busy={busyKey !== null}
        onClose={() => setConfirmDialog(null)}
      />

      {takeover && (
        <TakeoverOverlay
          cabin={takeover.cabin}
          session={takeover.session}
          viewOnly={takeover.viewOnly}
          onToggleViewOnly={() =>
            setTakeover((t) => (t ? { ...t, viewOnly: !t.viewOnly } : null))
          }
          onOpenSystemScreenSharing={() =>
            void invoke("open_cabin_desktop", { name: takeover.cabin }).catch(
              (e) => notify("err", String(e))
            )
          }
          onClose={() => void handleCloseTakeover()}
        />
      )}
    </div>
  );
}
