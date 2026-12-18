import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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
import type {
  BannerNotice,
  BootstrapReport,
  CabinEvent,
  InboxItem,
  CabinStatus,
  LaunchMode,
  EmbeddedVncSession,
  ExecOutput,
  GuestHealth,
  McpClientStatus,
  CliDelivery,
  McpProbeResult,
  NetworkState,
  OverviewPayload,
  SkillTargetStatus,
  StartProxyRiskAssessment,
  StateChangePayload,
} from "./types";
import {
  buildProxyStartConfirm,
  callerLabel,
  firstRunStep,
  isProxyStartupBlockedError,
} from "./utils";

type CachedThumb = { id: string; url: string };
type SyncNotice = { text: string; name?: string; id?: string };

type PreparationKind = "image" | "engine";
type PreparationPlan = {id: number; kind: PreparationKind; download: number; expanded: number; free: number};

export function App() {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [nav, setNav] = useState<NavMode>({ kind: "cabin", name: "" });
  const [tab, setTab] = useState<InspectorTab>("overview");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerNotice | null>(null);
  const [lastSyncNotice, setLastSyncNotice] = useState<SyncNotice | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(
    null
  );

  // 视口静态预览与只读实时画面
  const [thumbs, setThumbs] = useState<Record<string, CachedThumb | null>>({});
  const displayed = useRef(thumbs);
  const dismissedPreview = useRef(new Map<string, string | null | undefined>());
  useEffect(() => { displayed.current = thumbs; }, [thumbs]);
  const [capturing, setCapturing] = useState<Record<string, boolean>>({});
  const overviewSeq = useRef(0);
  const acceptedOverview = useRef(0);
  const overviewRetry = useRef<number | undefined>(undefined);
  const manualPublications = useRef(new Map<string, number>());
  const pendingPreviews = useRef(new Map<string, CabinEvent | null>());
  const [live, setLive] = useState<{owner: string; request: number; session: EmbeddedVncSession}>();
  const liveSeq = useRef(0);
  const liveRequest = useRef<number | undefined>(undefined);
  const closeLive = useCallback(async () => {
    const request = liveRequest.current;
    if (request === undefined) return;
    liveRequest.current = undefined;
    setLive(undefined);
    await invoke("close_embedded_vnc", { request }).catch(() => {});
  }, []);

  // 网络、体检、审计流、交互式终端（含 cwd 目录记忆）、MCP & Skill & 初装自举
  const [networkStates, setNetworkStates] = useState<Record<string, NetworkState>>({});
  const [guestHealth, setGuestHealth] = useState<Record<string, GuestHealth>>({});
  const [events, setEvents] = useState<CabinEvent[]>([]);
  const [eventsFailed, setEventsFailed] = useState(false);
  const eventsSeq = useRef(0);
  const [inbox, setInbox] = useState<{key: string; items: InboxItem[] | null}>();
  const [termLogs, setTermLogs] = useState<Record<string, TerminalEntry[]>>({});
  const [termCwds, setTermCwds] = useState<Record<string, string>>({});
  const [mcpClients, setMcpClients] = useState<McpClientStatus[]>([]);
  const [skillTargets, setSkillTargets] = useState<SkillTargetStatus[]>([]);
  const [mcpProbe, setMcpProbe] = useState<McpProbeResult | null>(null);
  const [delivery, setDelivery] = useState<CliDelivery>();
  const cliSeq = useRef(0);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [preparing, setPreparing] = useState<{id?: number; label: string; stopping?: boolean}>();
  const [release, setRelease] = useState<{version: string; newer: boolean}>();
  const [bootstrapReport, setBootstrapReport] = useState<BootstrapReport | null>(
    null
  );

  const activeCabinNameRef = useRef<string>("");
  const syncInFlightRef = useRef(false);
  const syncPendingRef = useRef<StateChangePayload | null | undefined>(undefined);

  const notify = useCallback(
    (
      kind: "ok" | "err",
      text: string,
      action?: { label: string; onClick: () => void }
    ) => {
      setBanner({
        kind,
        text,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
    },
    []
  );

  useEffect(() => {
    if (!banner || banner.kind === "err") return;
    const ms = banner.actionLabel ? 9000 : 4500;
    const t = window.setTimeout(() => setBanner(null), ms);
    return () => window.clearTimeout(t);
  }, [banner]);

  useEffect(() => {
    if (!lastSyncNotice) return;
    const t = window.setTimeout(() => setLastSyncNotice(null), 6500);
    return () => window.clearTimeout(t);
  }, [lastSyncNotice]);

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

  const loadEvents = useCallback(async (cabinName: string) => {
    if (cabinName !== activeCabinNameRef.current) return;
    const seq = ++eventsSeq.current;
    try {
      const list = await invoke<CabinEvent[]>("list_cabin_events", { cabin: cabinName, limit: 40 });
      if (seq !== eventsSeq.current) return;
      setEvents(list);
      setEventsFailed(false);
    } catch {
      if (seq !== eventsSeq.current) return;
      setEvents([]);
      setEventsFailed(true);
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

  const readPreview = useCallback(async (cabin: CabinStatus, seq: number) => {
    const { name, preview_id } = cabin;
    const publication = manualPublications.current.get(name);
    const current = () => {
      const pending = pendingPreviews.current.get(name);
      return seq === acceptedOverview.current && manualPublications.current.get(name) === publication &&
        (!pending?.preview_id || pending.preview_id === preview_id);
    };
    try {
      let image = displayed.current[name];
      if (!image || image.id !== preview_id) {
        const fresh = await invoke<CachedThumb | null>("read_cached_thumb", { name });
        if (!current()) return;
        if (!fresh || fresh.id !== preview_id) throw Error("预览已变化");
        const img = new Image();
        img.src = fresh.url;
        await img.decode();
        if (!current()) return;
        image = fresh;
        dismissedPreview.current.delete(name);
        setThumbs(prev => ({ ...prev, [name]: fresh }));
      }
      const event = pendingPreviews.current.get(name);
      pendingPreviews.current.delete(name);
      if (event?.ok && event.preview_id && event.preview_id === image.id) {
        setLastSyncNotice({ name, id: image.id, text: `${callerLabel(event.caller)} 刚刚同步 · ${name} 截图` });
      }
    } catch {
      if (!current()) return;
      // Retain the publication until a retry decodes it, or a new version replaces it.
      setThumbs(prev => ({ ...prev, [name]: null }));
      setLastSyncNotice(prev => prev?.name === name ? null : prev);
    }
  }, []);

  const loadOverview = useCallback(
    async function refresh(silent = false, retryMs = 1000) {
      window.clearTimeout(overviewRetry.current);
      if (!silent) setLoading(true);
      const seq = ++overviewSeq.current;
      try {
        const data = await invoke<OverviewPayload>("get_overview");
        if (seq !== overviewSeq.current) return null;
        acceptedOverview.current = seq;
        setOverview(data);
        // A transient metadata failure can begin and end between two watcher
        // samples. Retry it locally even if both samples look identical.
        if (data.cabins.some(c => c.running && c.preview_unreadable)) {
          overviewRetry.current = window.setTimeout(() => {
            if (seq === overviewSeq.current) void refresh(true);
          }, 3000);
        }
        // Lifecycle changes must never wait for a file read or image decoder.
        const previews = data.cabins.filter(c => c.running && c.preview_path);
        for (const [name, id] of dismissedPreview.current) {
          if (!data.cabins.some(c => c.running && c.name === name && c.preview_id === id &&
              (c.preview_unreadable || c.preview_path))) dismissedPreview.current.delete(name);
        }
        for (const [name, event] of pendingPreviews.current) {
          const c = data.cabins.find(item => item.name === name);
          // No identity is known during a metadata error. Keep the event, not
          // the pixels, until we can compare the recovered publication ID.
          if (c?.running && c.preview_unreadable && !c.preview_id) continue;
          if (!c?.running || !c.preview_path || (event?.preview_id && event.preview_id !== c.preview_id)) {
            pendingPreviews.current.delete(name);
          }
        }
        setThumbs(prev => Object.fromEntries(previews.flatMap(c => {
          const image = prev[c.name];
          return image !== undefined && (image === null || image.id === c.preview_id) ? [[c.name, image]] : [];
        })));
        for (const cabin of previews) void readPreview(cabin, seq);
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
          if (c.running) {
            void loadNetworkState(c.name);
          }
        }
        return data;
      } catch (e) {
        if (seq !== overviewSeq.current) return null;
        setLastSyncNotice(null);
        const failed = [...pendingPreviews.current.keys()];
        if (failed.length) {
          const invalidate = failed.filter(name => !displayed.current[name] ||
            displayed.current[name]?.id !== pendingPreviews.current.get(name)?.preview_id);
          setThumbs(prev => ({ ...prev, ...Object.fromEntries(invalidate.map(name => [name, null])) }));
        }
        // The watcher consumes each change once. Retry a failed overview even
        // when no further event arrives; a newer refresh supersedes this one.
        overviewRetry.current = window.setTimeout(() => {
          if (seq === overviewSeq.current) void refresh(true, Math.min(8000, retryMs * 2));
        }, retryMs);
        if (!silent) notify("err", String(e));
        return null;
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [notify, loadNetworkState, readPreview]
  );

  useEffect(() => {
    void loadOverview();
    void loadMcpAndSkills();
    return () => {
      ++overviewSeq.current;
      window.clearTimeout(overviewRetry.current);
    };
  }, [loadOverview, loadMcpAndSkills]);

  const activeCabin: CabinStatus | null =
    nav.kind === "cabin"
      ? overview?.cabins.find((c) => c.name === nav.name) ?? null
      : null;

  const workspaceKey = activeCabin ? `${activeCabin.name}/${activeCabin.instance_key}` : "";
  const liveOwner = activeCabin?.running ? JSON.stringify([workspaceKey, activeCabin.running_pid, activeCabin.ip, activeCabin.ssh_user]) : '';
  const liveTile = live?.owner === liveOwner ? live.session : undefined;
  useEffect(() => () => { void closeLive(); }, [liveOwner, closeLive]);
  useEffect(() => {
    activeCabinNameRef.current = activeCabin?.name ?? "";
    ++eventsSeq.current;
    setEvents([]);
    setEventsFailed(false);
    if (activeCabin) void loadEvents(activeCabin.name);
  }, [workspaceKey, loadEvents]);

  useEffect(() => {
    if (!activeCabin || tab !== "overview") return;
    let disposed = false;
    let fetching = false;
    const refresh = async () => {
      if (fetching || document.hidden) return;
      fetching = true;
      const items = await invoke<InboxItem[]>("recent_inbox", {name: activeCabin.name}).catch(() => null);
      if (!disposed) setInbox({ key: workspaceKey, items });
      fetching = false;
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [workspaceKey, tab]);

  // 跨进程实时同步核心：监听 Rust 后端推送的 MCP / CLI / Supervisor 状态变更 + 窗口聚焦兜底
  const syncFromExternal = useCallback(
    async (payload?: StateChangePayload) => {
      if (syncInFlightRef.current) {
        syncPendingRef.current = payload ?? null;
        return;
      }
      syncInFlightRef.current = true;
      try {
        const latest = payload?.latest_event;
        // 状态同步只读本机画面缓存，不能隐式触发舱内 SSH 录屏授权。
        const data = await loadOverview(true);
        const screenshot = latest && ["screen", "cabin_screenshot"].includes(latest.action);
        // readPreview can confirm an already displayed version synchronously.
        // An ordinary trailing action belongs in the log, not over its notice.
        if (data && !payload?.preview_events?.length && !pendingPreviews.current.size && latest?.ok &&
            (latest.caller === "mcp" || latest.caller === "cli") && latest.action !== "screen_export" && !screenshot) {
          setLastSyncNotice({ text: `${callerLabel(latest.caller)} 刚刚同步 · ${latest.action}` });
        }
        const targetName =
          activeCabinNameRef.current || data?.cabins[0]?.name || "";
        if (targetName) {
          void loadEvents(targetName);
        }
      } finally {
        syncInFlightRef.current = false;
        if (syncPendingRef.current !== undefined) {
          const next = syncPendingRef.current;
          syncPendingRef.current = undefined;
          void syncFromExternal(next ?? undefined);
        }
      }
    },
    [loadOverview, loadEvents]
  );

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let debounceTimer: number | null = null;
    let disposed = false;

    const scheduleSync = (payload?: StateChangePayload) => {
      if (payload?.reason === 'window-hidden') { void closeLive(); return; }
      const event = payload?.latest_event;
      const lifecycle = payload?.reason === 'registry' || payload?.reason === 'runtime' ||
        (event?.ok && /^(cabin_)?(start|stop|create|delete|rollback)$/.test(event.action));
      const publications = payload?.preview_events ?? (event ? [event] : []);
      let hasPreview = false;
      for (const publication of publications) {
        if (publication.ok && publication.cabin && publication.preview_id && ['screen', 'cabin_screenshot'].includes(publication.action)) {
          hasPreview = true;
          pendingPreviews.current.set(publication.cabin, publication);
        }
      }
      // A failed capture does not replace the pixels. Suppress both an existing
      // notice and a late confirmation, even if another action ended the batch.
      const failures = payload?.failed_previews ?? (event?.cabin && !event.ok &&
        ['screen', 'cabin_screenshot'].includes(event.action) ? [event.cabin] : []);
      for (const name of failures) {
        const pending = pendingPreviews.current.get(name);
        if (pending) pendingPreviews.current.set(name, { ...pending, ok: false });
        setLastSyncNotice(prev => prev?.name === name ? null : prev);
      }
      // Activity alone must not invalidate, debounce or restart an in-flight
      // state/preview read. Registry changes are flagged even in mixed batches.
      if (payload?.reason === 'events' && !lifecycle && !hasPreview) {
        const name = activeCabinNameRef.current;
        if (name) void loadEvents(name);
        if (event?.ok && ['cli', 'mcp'].includes(event.caller) && !pendingPreviews.current.size &&
            !['screen', 'screen_export', 'cabin_screenshot'].includes(event.action)) {
          setLastSyncNotice(prev => prev?.id ? prev : { text: `${callerLabel(event.caller)} 刚刚同步 · ${event.action}` });
        }
        return;
      }
      if (lifecycle) {
        ++overviewSeq.current;
        acceptedOverview.current = 0;
        // An already displayed image is no safer than an in-flight one once
        // the instance may have changed. Restore only from a fresh overview.
        displayed.current = {};
        // Keep existing error actions mounted until the new state resolves.
        setThumbs(prev => Object.fromEntries(Object.entries(prev).filter(([, image]) => image === null)));
      }
      const legacyShot = event?.ok && !event.preview_id && ["screen", "cabin_screenshot"].includes(event.action);
      if (event && event.action !== 'screen_export' && !legacyShot) setLastSyncNotice(null);
      if (hasPreview) ++overviewSeq.current;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void syncFromExternal(payload);
      }, 120);
    };

    void listen<StateChangePayload>("cabin:state-changed", (event) => {
      if (!disposed) {
        scheduleSync(event.payload);
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    const onWindowFocus = () => scheduleSync();
    const onVisibility = () => {
      if (document.visibilityState === "visible") scheduleSync();
      else void closeLive();
    };
    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      unlisten?.();
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [syncFromExternal, loadEvents, closeLive]);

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

  const checkCli = useCallback(async () => {
    const seq = ++cliSeq.current;
    setDelivery(undefined);
    setMcpProbe(null);
    try {
      const status = await invoke<CliDelivery>("inspect_cli");
      if (seq === cliSeq.current) setDelivery(status);
    } catch (e) {
      if (seq !== cliSeq.current) return;
      setDelivery(undefined);
      notify("err", String(e));
    }
  }, [notify]);

  useEffect(() => {
    if (nav.kind !== "mcp") return;
    void loadMcpAndSkills();
    void checkCli();
  }, [nav.kind, loadMcpAndSkills, checkCli]);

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

  async function showCaptured(name: string) {
    if (!pendingPreviews.current.has(name)) pendingPreviews.current.set(name, null);
    await loadOverview(true);
  }

  async function captureThumb(name: string) {
    if (capturing[name] === true) return;
    setBanner(null);
    setCapturing(prev => ({ ...prev, [name]: true }));
    try {
      await invoke("capture_cabin_thumb", { name });
      manualPublications.current.set(name, (manualPublications.current.get(name) ?? 0) + 1);
      pendingPreviews.current.set(name, null);
      await showCaptured(name);
    } catch (e) {
      notify("err", String(e));
    } finally {
      setCapturing(prev => ({ ...prev, [name]: false }));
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

  // A notification or a delayed IPC response can outlive the selected instance.
  const passwordRequest = useRef(0);
  useEffect(() => {
    setBanner(prev => prev?.actionLabel === "复制密码" ? null : prev);
    // A slow read must not reveal or copy a password after the user leaves,
    // even if the window regains focus before IPC replies.
    const invalidate = () => { ++passwordRequest.current; };
    window.addEventListener("blur", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      invalidate();
      window.removeEventListener("blur", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, [workspaceKey, activeCabin?.running, activeCabin?.running_pid, activeCabin?.ip, activeCabin?.ssh_user, tab]);

  async function readPassword(cabin: CabinStatus, copy = false) {
    if (activeCabinNameRef.current !== cabin.name) return;
    const request = ++passwordRequest.current;
    try {
      const password = await invoke<string>("read_screen_password", { name: cabin.name, instance: cabin.instance_key });
      if (request !== passwordRequest.current) return;
      if (!copy) return password;
      await navigator.clipboard.writeText(password);
      if (request === passwordRequest.current) notify("ok", "已复制屏幕共享密码");
    } catch {
      if (request === passwordRequest.current) notify("err", copy ? "未能复制密码，请重试。" : "未能读取密码，请刷新后重试。");
    }
  }

  async function handleOpenSystemScreenSharing(cabin: CabinStatus) {
    setBusyKey(`desktop-${cabin.name}`);
    setBanner(null);
    try {
      await invoke<string>("open_cabin_desktop", { name: cabin.name });
      const user = cabin.ssh_user || "admin";
      notify(
        "ok",
        `已打开屏幕共享（账号 ${user} · 连接类型请选「标准」），可点右侧复制密码`,
        {
          label: "复制密码",
          onClick: () => void readPassword(cabin, true),
        }
      );
    } catch (e) {
      notify("err", `打开系统屏幕共享失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleLiveTile(cabin: CabinStatus) {
    if (liveTile) return closeLive();
    if (!cabin.ip || busyKey || liveRequest.current !== undefined) return;
    const request = ++liveSeq.current;
    liveRequest.current = request;
    setBanner(null);
    setBusyKey(`tile-${cabin.name}`);
    try {
      const session = await invoke<EmbeddedVncSession>("open_embedded_vnc", {
        name: cabin.name, instance: cabin.instance_key, runningPid: cabin.running_pid, address: cabin.ip, request,
      });
      if (liveRequest.current === request) setLive({ owner: liveOwner, request, session });
      else await invoke("close_embedded_vnc", { request }).catch(() => {});
    } catch (e) {
      if (liveRequest.current !== request) return;
      void closeLive();
      notify("err", `开启实时画面失败：${String(e)}`);
    } finally {
      setBusyKey(key => key === `tile-${cabin.name}` ? null : key);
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

  async function handleStartCabin(cabin: CabinStatus, mode: LaunchMode, restartPid?: number) {
    const runningOther = !restartPid && switchable?.name !== cabin.name ? switchable : undefined;
    const needSwitch = !!runningOther;
    if (!restartPid && activeCount >= maxActive && !runningOther) {
      notify("err", "运行配额已满。请先保存工作，再单独停止不需要的计算舱。");
      return;
    }

    const executeStart = async (allowProxyRisk: boolean) => {
      setBusyKey(`start-${cabin.name}`);
      setBanner(null);
      try {
        await invoke("start_cabin", {
          name: cabin.name,
          switchFrom: runningOther ? {name: runningOther.name, instance: runningOther.instance_key, pid: runningOther.running_pid} : null,
          instance: cabin.instance_key,
          restartPid,
          mode,
          allowProxyRisk,
        });
        await loadOverview(true);
        notify("ok", `计算舱 "${cabin.name}" 已就绪`);
        void loadNetworkState(cabin.name);
        if (tab === "activity") void loadEvents(cabin.name);
      } catch (e) {
        if (!allowProxyRisk && isProxyStartupBlockedError(e)) {
          const spec = buildProxyStartConfirm(
            cabin.name,
            null,
            needSwitch && runningOther ? runningOther.name : null,
            !!restartPid
          );
          setConfirmDialog({
            ...spec,
            onConfirm: () => {
              setConfirmDialog(null);
              void executeStart(true);
            },
          });
          return;
        }
        await loadOverview(true);
        notify("err", String(e));
      } finally {
        setBusyKey(null);
      }
    };

    // Keep the button busy during a slow preflight; the backend rechecks before launch.
    setBusyKey(`start-${cabin.name}`);
    let proxyAssessment: StartProxyRiskAssessment | null = null;
    try {
      proxyAssessment = await invoke<StartProxyRiskAssessment>(
        "check_start_proxy_risk",
        { name: cabin.name }
      );
    } catch {
      proxyAssessment = null;
    } finally {
      setBusyKey(null);
    }

    if (proxyAssessment?.blocked) {
      const spec = buildProxyStartConfirm(
        cabin.name,
        proxyAssessment,
        needSwitch && runningOther ? runningOther.name : null,
        !!restartPid
      );
      setConfirmDialog({
        ...spec,
        onConfirm: () => {
          setConfirmDialog(null);
          void executeStart(true);
        },
      });
      return;
    }

    if (needSwitch && runningOther) {
      setConfirmDialog({
        title: `切换到计算舱 "${cabin.name}"`,
        description: `需要先停止「${runningOther.name}」。正在运行的任务会中断，请先保存工作。`,
        detail: `这台 Mac 最多同时运行 ${maxActive} 个计算舱。已保存的文件和快照会保留。`,
        confirmLabel: "停止旧舱并启动",
        danger: true,
        onConfirm: () => {
          setConfirmDialog(null);
          void executeStart(false);
        },
      });
      return;
    }

    await executeStart(false);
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
      if (!report.ok) setNav({ kind: "env" });
      await Promise.all([loadOverview(true), loadMcpAndSkills()]);
      notify(
        report.ok ? "ok" : "err",
        report.ok
          ? "已准备本机目录、连接密钥和使用指南。系统镜像与登录权限需单独确认。"
          : "部分初始化步骤需要关注，请查看下方详情"
      );
    } catch (e) {
      notify("err", String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function runPreparation({id, kind}: PreparationPlan) {
    setPreparing({id, label: kind === "image" ? "正在下载 macOS 镜像…" : "正在安装 Tart…"});
    const progress = new Channel<number>();
    progress.onmessage = value => setPreparing(current => current?.id === id && !current.stopping && kind === "image"
      ? {id, label: value === 100 ? "下载完成，正在核对镜像…" : `正在下载 macOS 镜像 · ${value}%`} : current);
    try {
      const done = await invoke<boolean>("run_preparation", { id, progress });
      notify("ok", !done ? "已取消准备。可重新检测或再试。" : kind === "image" ? "已找到下载的镜像。创建后还需验证登录权限。" : "Tart 已安装，镜像列表可读取。");
    } catch (e) {
      notify("err", String(e));
    } finally {
      await loadOverview(true);
      setPreparing(undefined);
    }
  }

  async function planPreparation(kind: PreparationKind) {
    if (preparing) return;
    setBanner(null);
    setPreparing({label: kind === "image" ? "正在查询镜像大小，尚未下载…" : "正在检查 Homebrew…"});
    try {
      const plan = await invoke<PreparationPlan>("plan_preparation", {kind});
      const gib = (n: number) => (n / 2 ** 30).toFixed(1);
      setConfirmDialog(kind === "image" ? {
        title: "下载 macOS Sequoia 镜像？",
        description: `从 ghcr.io 下载 Cirrus Labs 基础镜像，预计 ${gib(plan.download)} GiB。虚拟磁盘容量 ${gib(plan.expanded)} GiB，所在磁盘可用 ${plan.free} GiB。`,
        detail: "不会清理已有镜像，也不会启动计算舱。下载期间可以取消，已传输的数据可能保留在本机缓存。",
        confirmLabel: "确认下载", onConfirm: () => void runPreparation(plan),
      } : {
        title: "安装 Tart 运行环境？",
        description: "将通过本机 Homebrew 下载并安装 cirruslabs/cli/tart 及所需依赖。不会下载系统镜像或启动计算舱。",
        detail: "不自动输入密码或授予权限。取消不会移除已经安装的依赖。",
        confirmLabel: "确认安装", onConfirm: () => void runPreparation(plan),
      });
    } catch (e) {
      notify("err", String(e));
    } finally {
      setPreparing(undefined);
    }
  }

  async function checkUpdate() {
    setCheckingUpdate(true);
    setRelease(undefined);
    setBanner(null);
    try {
      setRelease(await invoke("check_update"));
    } catch (e) {
      notify("err", String(e));
    } finally {
      setCheckingUpdate(false);
    }
  }

  function changeCli(rollback: boolean) {
    if (!delivery || busyKey || delivery.blocked) return;
    const { installed, previous, bundled } = delivery;
    const target = rollback ? previous : bundled;
    if (!target) return;
    const apply = async () => {
      const seq = ++cliSeq.current;
      setBusyKey("cli-update");
      setMcpProbe(null);
      try {
        const result = await invoke<CliDelivery>("apply_cli", {
          rollback, expected: installed?.hash ?? null, target: target.hash, backup: previous?.hash ?? null,
        });
        if (seq === cliSeq.current) setDelivery(result);
        else await checkCli();
        notify("ok", rollback ? "已回退命令行。请在任务结束后重新连接 MCP。" : "命令行已同步。不会自动重启正在使用的 MCP。");
        await loadOverview(true);
      } catch (e) {
        notify("err", String(e));
        await checkCli();
      } finally {
        setBusyKey(null);
      }
    };
    if (!installed) return void apply();
    setConfirmDialog({
      title: rollback ? "回退命令行？" : "同步命令行？",
      description: `将 ~/.local/bin/cabin 从 ${installed.version}（${installed.hash.slice(0, 8)}）切换到 ${target.version}（${target.hash.slice(0, 8)}）。计算舱和正在运行的任务不会停止。`,
      detail: rollback ? "旧版可能缺少安全修复。只回退命令行，不更改桌面应用、使用指南或客户端配置。" : "保留当前版本作为唯一备份。不改使用指南和客户端配置。请在任务结束后重新连接 MCP。",
      confirmLabel: rollback ? "确认回退" : "确认同步", danger: rollback,
      onConfirm: () => void apply(),
    });
  }

  async function handleTestMcp() {
    if (!delivery?.usable) return;
    const seq = ++cliSeq.current;
    setBusyKey("mcp-test");
    setMcpProbe(null);
    try {
      const res = await invoke<McpProbeResult>("test_mcp_server", {
        entry: delivery.entry, expected: delivery.installed?.hash ?? null,
      });
      if (seq !== cliSeq.current) return;
      setMcpProbe(res);
      notify(
        res.ok ? "ok" : "err",
        res.ok
          ? `MCP 通信正常（${res.protocol_version} · ${res.tool_count} 工具 · ${res.latency_ms}ms）`
          : res.error || "MCP 验证失败"
      );
    } catch (e) {
      if (seq !== cliSeq.current) return;
      notify("err", String(e));
      await checkCli();
    } finally {
      setBusyKey(null);
    }
  }

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(() => notify("ok", label), () => notify("err", "复制失败，请手动复制。"));
  };

  const running = overview?.cabins.filter(c => c.running) ?? [];
  const activeCount = Math.max(running.length, overview?.doctor.running_vms?.length ?? 0);
  const maxActive = overview?.doctor.max_active_cabins ?? 1;
  const switchable = maxActive === 1 && activeCount === 1 && running[0]?.running_pid &&
    overview?.doctor.running_vms?.[0] === running[0].vm_name ? running[0] : undefined;
  const envOkCount =
    overview?.doctor.checks.filter((c) => c.status === "ok").length ?? 0;
  const envTotal = overview?.doctor.checks.length ?? 0;
  const configuredClientsCount = mcpClients.filter((c) => c.configured).length;
  const skillInstalledCount = skillTargets.filter((s) => s.installed).length;
  const cabinBin = overview?.cabin_bin || "cabin";
  const canCreate = !preparing && firstRunStep(overview?.doctor) === "ready";
  const openCreate = () => {
    if (canCreate) setShowCreate(true);
    else setNav({ kind: overview?.cabins.length ? "env" : "cabin", name: "" });
  };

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
          if (nav.kind === "mcp") void checkCli();
          void loadMcpAndSkills();
        }}
        canCreate={canCreate}
        inventoryAvailable={overview?.doctor.inventory_available ?? false}
        onOpenCreate={openCreate}
      />

      <main className="main">
        {preparing && <div className="toast-wrap"><div className="toast" role="status">
          <span className="toast-text">{preparing.stopping ? "正在取消…" : preparing.label}</span>
          {preparing.id !== undefined && <button className="btn btn-sm" disabled={preparing.stopping} onClick={() => {
            setPreparing({...preparing, stopping: true});
            void invoke("cancel_preparation", {id: preparing.id}).catch(e => notify("err", String(e)));
          }}>取消准备</button>}
        </div></div>}
        {(nav.kind === "env" || (nav.kind === "cabin" && !activeCabin)) && banner && (
          <div className="toast-wrap" role="status">
            <div className={`toast ${banner.kind}`}>
              <span className="toast-text">{banner.text}</span>
              <button className="btn btn-sm" onClick={() => setBanner(null)}>关闭</button>
            </div>
          </div>
        )}
        {nav.kind === "cabin" && activeCabin && (
          <CabinWorkspace
            cabin={activeCabin}
            tab={tab}
            busyKey={busyKey}
            banner={banner ?? (activeCabin.running && !dismissedPreview.current.has(activeCabin.name) &&
              (thumbs[activeCabin.name] === null || activeCabin.preview_unreadable) ? {
              kind: "err",
              text: `${activeCabin.name} 预览读取失败。可重新读取，无需再次截图。`,
              actionLabel: "重新读取",
              onAction: () => void showCaptured(activeCabin.name),
            } : null)}
            lastSyncNotice={!lastSyncNotice?.id || (lastSyncNotice.name === activeCabin.name &&
              thumbs[activeCabin.name]?.id === lastSyncNotice.id) ? lastSyncNotice?.text : null}
            activeCount={activeCount}
            maxActive={maxActive}
            runningOtherName={switchable?.name}
            thumbUrl={activeCabin.preview_unreadable ? undefined : thumbs[activeCabin.name]?.url}
            capturing={capturing[activeCabin.name] === true}
            liveTile={liveTile}
            onLiveDisconnect={() => {
              if (live && liveRequest.current === live.request) {
                void closeLive();
                notify("err", "实时画面已断开，请检查屏幕共享后重试。");
              }
            }}
            networkState={networkStates[activeCabin.name]}
            guestHealth={guestHealth[activeCabin.name]}
            events={events.filter(e => !e.cabin || e.cabin === activeCabin.name)}
            eventsFailed={eventsFailed}
            inbox={inbox?.key === workspaceKey ? inbox.items : undefined}
            termCwd={termCwds[activeCabin.name] || "~"}
            termEntries={termLogs[activeCabin.name] || []}
            onTabChange={setTab}
            onDismissBanner={() => {
              if (banner) setBanner(null);
              else {
                dismissedPreview.current.set(activeCabin.name, activeCabin.preview_id);
                setThumbs(prev => ({ ...prev, [activeCabin.name]: null }));
              }
            }}
            onStart={(mode) => void handleStartCabin(activeCabin, mode)}
            onSaveMode={(mode) => void runAction(`settings-${activeCabin.name}`, async () => {
              await invoke("save_desktop_mode", { name: activeCabin.name, instance: activeCabin.instance_key, mode });
              notify("ok", "已保存下次启动设置");
            })}
            onRestart={(mode) => setConfirmDialog({
              title: `重启「${activeCabin.name}」并应用设置？`,
              description: "重启会中断正在执行的任务，未保存的内容可能丢失。请先保存工作。",
              detail: [mode.native ? "打开窗口" : "后台运行", mode.isolate_audio ? "声音隔离" : "共享扬声器和麦克风", mode.isolate_clipboard ? "剪贴板隔离" : "双向共享剪贴板"].join(" · "),
              confirmLabel: "确认重启", danger: true,
              onConfirm: () => void handleStartCabin(activeCabin, mode, activeCabin.running_pid ?? undefined),
            })}
            onFocusNative={() => void runAction(`desktop-${activeCabin.name}`, async () => {
              await invoke("focus_native_window", { name: activeCabin.name, instance: activeCabin.instance_key, runningPid: activeCabin.running_pid });
            })}
            onStop={() => setConfirmDialog({
              title: `停止「${activeCabin.name}」？`,
              description: "停止会中断正在执行的任务，未保存的内容可能丢失。请先保存工作。",
              detail: activeCabin.detachable ? "只是暂时离开？关闭接管窗口即可，任务会继续运行。" : undefined,
              confirmLabel: "确认停止", danger: true,
              onConfirm: () => void runAction(`stop-${activeCabin.name}`, async () => {
                await closeLive();
                await invoke("stop_cabin", { name: activeCabin.name, instance: activeCabin.instance_key, runningPid: activeCabin.running_pid });
                notify("ok", `计算舱 "${activeCabin.name}" 已停止`);
                if (tab === "activity") void loadEvents(activeCabin.name);
              }),
            })}
            onToggleLiveTile={() => void handleToggleLiveTile(activeCabin)}
            onCaptureThumb={() => void captureThumb(activeCabin.name)}
            onOpenSystemScreenSharing={() =>
              void handleOpenSystemScreenSharing(activeCabin)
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
                detail: "请先导出要保留的文件。回滚会中断任务，快照后的磁盘改动将丢失。快照本身保留，计算舱保持停止。",
                confirmLabel: "确认回滚",
                danger: true,
                onConfirm: () => {
                  const target = activeCabin.name;
                  setConfirmDialog(null);
                  void runAction(`rb-${tag}`, async () => {
                    await invoke("rollback_cabin", { name: target, tag });
                    notify("ok", `已回滚到快照 "${tag}"，计算舱已停止。需要继续工作时请重新启动。`);
                  });
                },
              })
            }
            onProbeHealth={() => void probeGuest(activeCabin.name)}
            onExecCommand={(cmd) => void handleExecCommand(activeCabin.name, cmd)}
            onClearTerminal={() =>
              setTermLogs((prev) => ({ ...prev, [activeCabin.name]: [] }))
            }
            onVerifyLogin={() => invoke<string>("verify_login", {name: activeCabin.name, instance: activeCabin.instance_key, runningPid: activeCabin.running_pid})}
            onReadPublicKey={() => invoke<string>("login_public_key", {name: activeCabin.name, instance: activeCabin.instance_key})}
            onReadPassword={() => readPassword(activeCabin)}
            onCopyPassword={() => void readPassword(activeCabin, true)}
            onCopyText={copyText}
          />
        )}

        {nav.kind === "cabin" && !activeCabin && !loading && (
          <OnboardingView
            doctor={overview?.doctor}
            preparing={!!preparing}
            onPrepare={kind => void planPreparation(kind)}
            configuredClientsCount={configuredClientsCount}
            skillInstalledCount={skillInstalledCount}
            bootstrapping={busyKey === "bootstrap"}
            onBootstrap={() => void handleBootstrapHost()}
            onOpenCreate={openCreate}
            onRefresh={() => void loadOverview()}
            onCopy={(text) => copyText(text, "已复制命令，请在终端运行。")}
            onOpenMcp={() => setNav({ kind: "mcp" })}
            onOpenEnv={() => setNav({ kind: "env" })}
          />
        )}

        {nav.kind === "mcp" && (
          <AgentMcpView
            cabinBin={delivery?.entry ?? cabinBin}
            delivery={delivery}
            onCheckCli={() => void checkCli()}
            onChangeCli={changeCli}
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
            release={release}
            checking={checkingUpdate}
            onCheckUpdate={() => void checkUpdate()}
            onOpenRelease={version => void invoke("open_release", { version }).catch(e => notify("err", String(e)))}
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
        open={showCreate && canCreate}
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
    </div>
  );
}
