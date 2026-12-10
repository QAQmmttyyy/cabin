import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LiveDesktop } from "./LiveDesktop";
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

type ToastState = { kind: "ok" | "error"; text: string } | null;

export function App() {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState>(null);
  const [showDoctor, setShowDoctor] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showMcp, setShowMcp] = useState(false);

  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [liveTiles, setLiveTiles] = useState<Record<string, EmbeddedVncSession>>({});
  const [takeover, setTakeover] = useState<{
    cabin: CabinStatus;
    session: EmbeddedVncSession;
    viewOnly: boolean;
    connStatus: "connecting" | "connected" | "disconnected";
  } | null>(null);
  const [guestHealth, setGuestHealth] = useState<Record<string, GuestHealth>>(
    {}
  );
  const [openDrawer, setOpenDrawer] = useState<
    Record<string, "snapshots" | "health" | "exec" | null>
  >({});
  const [snapInput, setSnapInput] = useState<Record<string, string>>({});
  const [execInput, setExecInput] = useState<Record<string, string>>({});
  const [execOutput, setExecOutput] = useState<Record<string, ExecOutput>>({});

  // 新建弹窗状态
  const [newName, setNewName] = useState("");
  const [newBlueprint, setNewBlueprint] = useState("macos-gui-audio");
  const [newBase, setNewBase] = useState("");
  const [newCpu, setNewCpu] = useState(2);
  const [newMemory, setNewMemory] = useState(4096);
  const [newProject, setNewProject] = useState("");
  const [isolateAudio, setIsolateAudio] = useState(true);
  const [isolateClipboard, setIsolateClipboard] = useState(true);

  const flash = useCallback((kind: "ok" | "error", text: string) => {
    setToast({ kind, text });
  }, []);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const data = await invoke<OverviewPayload>("get_overview");
      setOverview(data);
      const hasProblem = data.doctor.checks.some((c) => c.status !== "ok");
      if (hasProblem) setShowDoctor(true);

      // 并发加载已有缓存缩略图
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
            // 忽略单张预览读取失败
          }
        })
      );
    } catch (e) {
      flash("error", `加载状态失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [flash]);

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
      flash("error", "请先输入计算舱名称（如 chatfly-dev）");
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
            project: newProject.trim() || null,
            isolate_audio: isolateAudio,
            isolate_clipboard: isolateClipboard,
          },
        }),
      `已创建隔离计算舱「${trimmed}」，默认键鼠/音频/剪贴板全隔离`
    );
    if (created) {
      setShowCreate(false);
      setNewName("");
      setNewProject("");
      await refresh(true);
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
      `计算舱「${cabin.name}」已在后台静默就绪，零鼠标/声音打扰`
    );
    if (res) {
      await refresh(true);
      void handleCaptureThumb(cabin.name, true);
    }
  }

  async function handleStop(cabin: CabinStatus) {
    setLiveTiles((prev) => {
      const next = { ...prev };
      delete next[cabin.name];
      return next;
    });
    if (takeover?.cabin.name === cabin.name) {
      setTakeover(null);
    }
    void invoke("close_embedded_vnc", { name: cabin.name }).catch(() => {});
    const res = await withBusy(
      `stop:${cabin.name}`,
      () => invoke<CabinStatus>("stop_cabin", { name: cabin.name }),
      `计算舱「${cabin.name}」已优雅停止，宿主机内存已释放`
    );
    if (res) await refresh(true);
  }

  async function handleOpenEmbedded(cabin: CabinStatus, viewOnly = false) {
    const session = await withBusy(
      `vnc:${cabin.name}`,
      () => invoke<EmbeddedVncSession>("open_embedded_vnc", { name: cabin.name })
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
    const session = await withBusy(
      `live:${cabin.name}`,
      () => invoke<EmbeddedVncSession>("open_embedded_vnc", { name: cabin.name })
    );
    if (session) {
      setLiveTiles((prev) => ({ ...prev, [cabin.name]: session }));
    }
  }

  async function handleOpenSystemDesktop(cabin: CabinStatus) {
    await withBusy(
      `open:${cabin.name}`,
      () => invoke<string>("open_cabin_desktop", { name: cabin.name }),
      `已呼出「${cabin.name}」系统屏幕共享窗口`
    );
  }

  async function handleCaptureThumb(name: string, quiet = false) {
    const url = await withBusy(
      `thumb:${name}`,
      () => invoke<string>("capture_cabin_thumb", { name }),
      quiet ? undefined : `已无感刷新「${name}」桌面画面（未抢宿主机焦点）`
    );
    if (url) {
      setThumbs((prev) => ({ ...prev, [name]: url }));
    }
  }

  async function handleProbeHealth(name: string) {
    setOpenDrawer((prev) => ({ ...prev, [name]: "health" }));
    const res = await withBusy(`health:${name}`, () =>
      invoke<GuestHealth>("probe_guest_health", { name })
    );
    if (res) {
      setGuestHealth((prev) => ({ ...prev, [name]: res }));
    }
  }

  async function handleSnapshot(name: string) {
    const tag = (snapInput[name] || "").trim() || `snap-${Math.floor(Date.now() / 1000)}`;
    const res = await withBusy(
      `snap:${name}`,
      () => invoke("snapshot_cabin", { name, tag, note: null }),
      `已为「${name}」创建秒级 APFS 快照「${tag}」`
    );
    if (res) {
      setSnapInput((prev) => ({ ...prev, [name]: "" }));
      await refresh(true);
    }
  }

  async function handleRollback(name: string, tag: string) {
    if (
      !window.confirm(
        `确定将计算舱「${name}」回滚到快照「${tag}」？当前未快照的更改将被还原。`
      )
    ) {
      return;
    }
    const res = await withBusy(
      `rollback:${name}`,
      () => invoke("rollback_cabin", { name, tag }),
      `计算舱「${name}」已秒级回滚到快照「${tag}」`
    );
    if (res) await refresh(true);
  }

  async function handleDelete(name: string) {
    if (
      !window.confirm(
        `确定彻底删除计算舱「${name}」及其全部快照？此操作不可恢复。`
      )
    ) {
      return;
    }
    const res = await withBusy(
      `delete:${name}`,
      () => invoke("delete_cabin", { name }),
      `已删除计算舱「${name}」并回收磁盘`
    );
    if (res !== null) await refresh(true);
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

  function toggleDrawer(
    name: string,
    target: "snapshots" | "health" | "exec"
  ) {
    setOpenDrawer((prev) => ({
      ...prev,
      [name]: prev[name] === target ? null : target,
    }));
  }

  const doctor = overview?.doctor;
  const cabins = overview?.cabins ?? [];
  const okChecks = doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const totalChecks = doctor?.checks.length ?? 0;
  const activeCount = doctor?.running_vms.length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">C</div>
          <div>
            <h1>Cabin</h1>
            <p className="brand-sub">
              AI Agent 独立计算舱总控台 · 硬件四隔离，绝不打扰宿主机
            </p>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            className="btn"
            onClick={() => setShowMcp(true)}
            disabled={busyKey !== null}
          >
            MCP 接入
          </button>
          <button
            className="btn"
            onClick={() => void refresh()}
            disabled={loading || busyKey !== null}
          >
            {loading ? "刷新中…" : "刷新状态"}
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (doctor?.available_bases.length && !newBase) {
                setNewBase(doctor.available_bases[0]);
              }
              setShowCreate(true);
            }}
            disabled={busyKey !== null}
          >
            + 新建计算舱
          </button>
        </div>
      </header>

      <main className="content">
        {toast && (
          <div className={`toast ${toast.kind}`} role="status">
            <span>{toast.text}</span>
            <button className="btn" onClick={() => setToast(null)}>
              关闭
            </button>
          </div>
        )}

        {doctor && (
          <section className="stats-bar">
            <div className="stat-pill">
              <span className="stat-label">活跃计算舱 / 宿主机配额</span>
              <span className="stat-value">
                {activeCount} / {doctor.max_active_cabins} 台
              </span>
            </div>
            <div className="stat-pill">
              <span className="stat-label">宿主机硬件资源</span>
              <span className="stat-value">
                {doctor.host_arch} · {doctor.host_memory_gb} GB 内存 · 磁盘剩{" "}
                {doctor.disk_free_gb} GB
              </span>
            </div>
            <div className="stat-pill">
              <span className="stat-label">Tart 虚拟化底座</span>
              <span className="stat-value">
                v{doctor.tart_version} · {doctor.available_bases.length} 个黄金镜像
              </span>
            </div>
            <button
              type="button"
              className="stat-pill clickable"
              onClick={() => setShowDoctor((v) => !v)}
              style={{ textAlign: "left" }}
            >
              <span className="stat-label">
                环境与依赖体检（点击{showDoctor ? "收起" : "展开"}）
              </span>
              <span className="stat-value">
                {okChecks} / {totalChecks} 项通过
              </span>
            </button>
          </section>
        )}

        {doctor && showDoctor && (
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">宿主机关联程序与环境依赖体检</h2>
              <button className="btn" onClick={() => setShowDoctor(false)}>
                收起
              </button>
            </div>
            <div className="checks-grid">
              {doctor.checks.map((c) => (
                <div key={c.id} className={`check-item ${c.status}`}>
                  <div className="check-head">
                    <span className={`dot ${c.status}`} />
                    <span>{c.label}</span>
                  </div>
                  <div className="check-detail">{c.detail}</div>
                  {c.hint && <div className="check-hint">建议：{c.hint}</div>}
                </div>
              ))}
            </div>
          </section>
        )}

        {cabins.length === 0 && !loading ? (
          <section className="empty-state">
            <h2>还没有创建任何独立计算舱</h2>
            <p>
              点击右上角「+ 新建计算舱」，即可基于本机黄金底座秒级 APFS 克隆出一台独立
              macOS 电脑（默认隔离键鼠、屏幕、音频与剪贴板），让 Agent
              在里面安心开发和跑端到端测试，绝不抢你的鼠标。
            </p>
            <button
              className="btn primary"
              onClick={() => {
                if (doctor?.available_bases.length && !newBase) {
                  setNewBase(doctor.available_bases[0]);
                }
                setShowCreate(true);
              }}
            >
              + 立即创建第一个计算舱
            </button>
          </section>
        ) : (
          <section className="cabin-grid">
            {cabins.map((cabin) => {
              const drawer = openDrawer[cabin.name] ?? null;
              const health = guestHealth[cabin.name];
              const execRes = execOutput[cabin.name];
              const thumb = thumbs[cabin.name];
              const liveTile = cabin.running ? liveTiles[cabin.name] : undefined;
              const cardBusy =
                busyKey !== null && busyKey.endsWith(`:${cabin.name}`);
              const needSwitch =
                !cabin.running &&
                doctor !== undefined &&
                activeCount >= doctor.max_active_cabins;

              return (
                <article
                  key={cabin.name}
                  className={`cabin-card ${cabin.running ? "running" : ""}`}
                >
                  <div className="preview-box">
                    {liveTile ? (
                      <LiveDesktop
                        session={liveTile}
                        viewOnly={true}
                        onDoubleClick={() => void handleOpenEmbedded(cabin, false)}
                      />
                    ) : thumb ? (
                      <img
                        src={thumb}
                        alt={`${cabin.name} 桌面预览`}
                        onClick={() => {
                          if (cabin.running) void handleOpenEmbedded(cabin, false);
                        }}
                      />
                    ) : (
                      <div className="preview-placeholder">
                        <strong>
                          {cabin.running ? "后台静默运行中" : "已停止 · 零内存占用"}
                        </strong>
                        <span style={{ fontSize: 12 }}>
                          {cabin.running
                            ? "点击右上角「实时画面」在卡片内动态监控，或点「内嵌接管桌面」直接操控"
                            : "硬件四隔离配置就绪：屏幕无窗 · 音频屏蔽 · 剪贴板屏蔽"}
                        </span>
                      </div>
                    )}

                    <div className="preview-overlay">
                      <span
                        className={`badge ${cabin.running ? "running" : "stopped"}`}
                      >
                        <span
                          className={`dot ${cabin.running ? "running" : "stopped"}`}
                        />
                        {cabin.running
                          ? liveTile
                            ? "实时监控中（双击接管）"
                            : "运行中"
                          : cabin.state}
                      </span>
                      {cabin.running && (
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            className="btn ghost-dark"
                            disabled={busyKey !== null}
                            onClick={() => void handleToggleLiveTile(cabin)}
                          >
                            {busyKey === `live:${cabin.name}`
                              ? "连接中…"
                              : liveTile
                                ? "关闭实时流"
                                : "实时画面"}
                          </button>
                          {!liveTile && (
                            <button
                              className="btn ghost-dark"
                              disabled={busyKey !== null}
                              onClick={() => void handleCaptureThumb(cabin.name)}
                            >
                              {busyKey === `thumb:${cabin.name}`
                                ? "抓屏中…"
                                : "抓静态图"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="card-body">
                    <div className="card-title-row">
                      <h3>{cabin.name}</h3>
                      <span style={{ fontSize: 12, color: "var(--text-soft)" }}>
                        {cabin.blueprint} · 底座 {cabin.base_image}
                      </span>
                    </div>

                    <div className="meta-list">
                      <span className="badge subtle">
                        {cabin.cpu} 核 / {(cabin.memory_mb / 1024).toFixed(1)} GB
                      </span>
                      <span className="badge subtle">
                        磁盘 {cabin.disk_size_gb} GB
                      </span>
                      {cabin.ip && (
                        <span className="badge subtle">IP {cabin.ip}</span>
                      )}
                      <span className="badge subtle">
                        {cabin.isolate_audio ? "音频已隔离" : "音频共享"} ·{" "}
                        {cabin.isolate_clipboard ? "剪贴板已隔离" : "剪贴板共享"}
                      </span>
                      <span className="badge subtle">
                        快照 {cabin.snapshots.length} 个
                      </span>
                    </div>

                    <div className="card-actions">
                      {cabin.running ? (
                        <>
                          <button
                            className="btn primary"
                            disabled={busyKey !== null}
                            onClick={() => void handleOpenEmbedded(cabin, false)}
                          >
                            {busyKey === `vnc:${cabin.name}`
                              ? "连接桌面中…"
                              : "内嵌接管桌面"}
                          </button>
                          <button
                            className="btn"
                            disabled={busyKey !== null}
                            onClick={() => void handleStop(cabin)}
                          >
                            {busyKey === `stop:${cabin.name}` ? "停止中…" : "停止"}
                          </button>
                          <button
                            className="btn"
                            disabled={busyKey !== null}
                            onClick={() => void handleProbeHealth(cabin.name)}
                          >
                            {busyKey === `health:${cabin.name}`
                              ? "体检中…"
                              : "舱内体检"}
                          </button>
                          <button
                            className="btn"
                            disabled={busyKey !== null}
                            onClick={() => toggleDrawer(cabin.name, "exec")}
                          >
                            快捷命令
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn primary"
                          disabled={busyKey !== null}
                          onClick={() => void handleStart(cabin, needSwitch)}
                        >
                          {busyKey === `start:${cabin.name}`
                            ? "启动中（等 SSH）…"
                            : needSwitch
                              ? "切换启动（自动停旧舱）"
                              : "静默启动"}
                        </button>
                      )}

                      <button
                        className="btn"
                        disabled={busyKey !== null}
                        onClick={() => toggleDrawer(cabin.name, "snapshots")}
                      >
                        快照与回滚
                      </button>
                      <button
                        className="btn"
                        disabled={busyKey !== null}
                        onClick={() => void handleOpenArtifacts(cabin.name)}
                      >
                        收件箱
                      </button>
                      <button
                        className="btn danger"
                        disabled={busyKey !== null}
                        onClick={() => void handleDelete(cabin.name)}
                      >
                        {cardBusy && busyKey === `delete:${cabin.name}`
                          ? "删除中…"
                          : "删除"}
                      </button>
                    </div>

                    {drawer === "snapshots" && (
                      <div className="sub-drawer">
                        <div className="inline-form">
                          <input
                            className="input"
                            placeholder="新快照标签，如 before-refactor"
                            value={snapInput[cabin.name] ?? ""}
                            onChange={(e) =>
                              setSnapInput((prev) => ({
                                ...prev,
                                [cabin.name]: e.target.value,
                              }))
                            }
                          />
                          <button
                            className="btn primary"
                            disabled={busyKey !== null}
                            onClick={() => void handleSnapshot(cabin.name)}
                          >
                            {busyKey === `snap:${cabin.name}`
                              ? "创建中…"
                              : "打 APFS 快照"}
                          </button>
                        </div>
                        {cabin.snapshots.length === 0 ? (
                          <div className="field-hint">
                            暂无快照。高风险改动前建议打一个秒级快照。
                          </div>
                        ) : (
                          cabin.snapshots.map((s) => (
                            <div key={s.tag} className="snap-row">
                              <div>
                                <strong>{s.tag}</strong>
                                <div className="field-hint">
                                  {new Date(s.created_at * 1000).toLocaleString()}
                                  {s.note ? ` · ${s.note}` : ""}
                                </div>
                              </div>
                              <button
                                className="btn"
                                disabled={busyKey !== null}
                                onClick={() =>
                                  void handleRollback(cabin.name, s.tag)
                                }
                              >
                                回滚到此快照
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {drawer === "health" && health && (
                      <div className="sub-drawer">
                        <div className="field-hint">
                          舱内系统：macOS {health.macos_version}
                        </div>
                        <div className="checks-grid">
                          {health.checks.map((c) => (
                            <div key={c.id} className={`check-item ${c.status}`}>
                              <div className="check-head">
                                <span className={`dot ${c.status}`} />
                                <span>{c.label}</span>
                              </div>
                              <div className="check-detail">{c.detail}</div>
                              {c.hint && (
                                <div className="check-hint">
                                  安装建议：{c.hint}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {drawer === "exec" && cabin.running && (
                      <div className="sub-drawer">
                        <div className="inline-form">
                          <input
                            className="input"
                            placeholder="在舱内执行命令，如 uname -a 或 ls -la ~"
                            value={execInput[cabin.name] ?? ""}
                            onChange={(e) =>
                              setExecInput((prev) => ({
                                ...prev,
                                [cabin.name]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                void handleExec(cabin.name);
                              }
                            }}
                          />
                          <button
                            className="btn primary"
                            disabled={busyKey !== null}
                            onClick={() => void handleExec(cabin.name)}
                          >
                            {busyKey === `exec:${cabin.name}` ? "执行中…" : "运行"}
                          </button>
                        </div>
                        {execRes && (
                          <pre className="code-block">
                            {`exit=${execRes.exit_code}\n${execRes.stdout}${execRes.stderr ? `\n[stderr]\n${execRes.stderr}` : ""}`}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>

      {showCreate && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (busyKey === null) setShowCreate(false);
          }}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>新建硬件隔离计算舱</h2>

            <div className="field">
              <label>计算舱名称</label>
              <input
                className="input"
                placeholder="例如 chatfly-dev 或 traybox-e2e"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                autoFocus
              />
              <span className="field-hint">
                仅允许字母、数字、-、_，建舱采用 APFS 写时复制，几秒完成且零重复磁盘占用。
              </span>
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

            <div className="inline-form">
              <div className="field" style={{ flex: 1 }}>
                <label>CPU 核数</label>
                <select
                  className="select"
                  value={newCpu}
                  onChange={(e) => setNewCpu(Number(e.target.value))}
                >
                  <option value={2}>2 核（轻量 / E2E 推荐）</option>
                  <option value={4}>4 核（舱内编译推荐）</option>
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>内存配额</label>
                <select
                  className="select"
                  value={newMemory}
                  onChange={(e) => setNewMemory(Number(e.target.value))}
                >
                  <option value={4096}>4 GB（16GB 宿主机最省心）</option>
                  <option value={6144}>6 GB（平衡编译与流畅）</option>
                  <option value={8192}>8 GB（重编译单舱）</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label>硬件隔离选项（默认全开）</label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isolateAudio}
                  onChange={(e) => setIsolateAudio(e.target.checked)}
                />
                屏蔽舱内音频透传到宿主机扬声器（强烈推荐开启）
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isolateClipboard}
                  onChange={(e) => setIsolateClipboard(e.target.checked)}
                />
                屏蔽宿主机与舱内剪贴板串扰（防止 Agent 覆盖你复制的内容）
              </label>
            </div>

            <div className="modal-footer">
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
                {busyKey === "create" ? "克隆底座中…" : "确认创建"}
              </button>
            </div>
          </div>
        </div>
      )}

      {takeover && (
        <div className="takeover-shell">
          <div className="takeover-bar">
            <div className="takeover-meta">
              <span className={`badge ${takeover.connStatus === "connected" ? "running" : "stopped"}`}>
                <span className={`dot ${takeover.connStatus === "connected" ? "running" : "warn"}`} />
                {takeover.connStatus === "connected"
                  ? takeover.viewOnly
                    ? "实时监控（只看不误触）"
                    : "键鼠已接管"
                  : takeover.connStatus === "connecting"
                    ? "正在直连舱内桌面…"
                    : "连接已断开"}
              </span>
              <strong>{takeover.cabin.name}</strong>
              <span style={{ fontSize: 12, color: "#94a3b8" }}>
                IP {takeover.session.ip} · 免密内嵌直连（退出后舱继续在后台运行）
              </span>
            </div>
            <div className="takeover-actions">
              <button
                className="btn ghost-dark"
                onClick={() =>
                  setTakeover((prev) =>
                    prev ? { ...prev, viewOnly: !prev.viewOnly } : null
                  )
                }
              >
                {takeover.viewOnly ? "切为键鼠接管" : "切为仅观看"}
              </button>
              <button
                className="btn ghost-dark"
                onClick={() => void handleOpenSystemDesktop(takeover.cabin)}
              >
                用系统屏幕共享打开
              </button>
              <button
                className="btn primary"
                onClick={() => setTakeover(null)}
              >
                退出接管（回总控台）
              </button>
            </div>
          </div>
          <div className="takeover-stage">
            <LiveDesktop
              session={takeover.session}
              viewOnly={takeover.viewOnly}
              onStatusChange={(s) =>
                setTakeover((prev) => (prev ? { ...prev, connStatus: s } : null))
              }
            />
          </div>
        </div>
      )}

      {showMcp && (
        <div className="modal-backdrop" onClick={() => setShowMcp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>接入任意 AI Agent（MCP / Skill）</h2>
            <p className="field-hint">
              Cabin 不绑定任何 Agent 框架。FlyAgent、Pi、Claude Code、Cursor
              只需添加以下标准 MCP 配置即可获得全部 14 个隔离计算舱控制工具：
            </p>
            <pre className="code-block">{MCP_SNIPPET}</pre>
            <div className="modal-footer">
              <button
                className="btn"
                onClick={() => {
                  void navigator.clipboard.writeText(MCP_SNIPPET);
                  flash("ok", "已复制 MCP 配置 JSON");
                }}
              >
                复制配置
              </button>
              <button
                className="btn primary"
                onClick={() => setShowMcp(false)}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
