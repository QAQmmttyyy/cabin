import { version } from "../../package.json";
import { IconCopy, IconRefresh, IconSparkles } from "../Icons";
import type { BootstrapReport, DoctorReport, EnvCheck } from "../types";
import { formatBaseImageLabel } from "../utils";

function formatCheckHintForGui(check: EnvCheck): {
  text: string;
  copyable: boolean;
} | null {
  if (!check.hint) return null;
  if (
    check.id === "host_proxy" &&
    (check.hint.includes("--allow-proxy-risk") ||
      check.hint.includes("CABIN_ALLOW_PROXY_RISK"))
  ) {
    return {
      text: "暂时无法连接时，可以稍后重试；如果只需离线操作，仍可启动计算舱。",
      copyable: false,
    };
  }
  return { text: check.hint, copyable: true };
}

export interface HostEnvViewProps {
  doctor?: DoctorReport;
  bootstrapReport?: BootstrapReport | null;
  loading: boolean;
  busy: boolean;
  bootstrapping?: boolean;
  onRefresh: () => void;
  onBootstrap: () => void;
  onCopyHint?: (text: string) => void;
  release?: { version: string; newer: boolean };
  checking?: boolean;
  onCheckUpdate: () => void;
  onOpenRelease: (tag: string) => void;
}

export function HostEnvView({
  doctor,
  bootstrapReport,
  loading,
  busy,
  bootstrapping = false,
  onRefresh,
  onBootstrap,
  onCopyHint, release, checking, onCheckUpdate, onOpenRelease,
}: HostEnvViewProps) {
  const okCount = doctor ? doctor.checks.filter((c) => c.status === "ok").length : 0;
  const totalCount = doctor?.checks.length ?? 0;

  return (
    <>
      <header className="topbar" data-tauri-drag-region>
        <div className="topbar-left">
          <div className="topbar-title-row">
            <h1 className="topbar-title">宿主机运行环境</h1>
          </div>
          <div className="topbar-meta">
            <span>虚拟化引擎、本地系统镜像与宿主机硬件依赖</span>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn"
            disabled={bootstrapping}
            onClick={onBootstrap}
          >
            <IconSparkles size={13} />
            {bootstrapping ? "初始化中…" : "一键初始化环境"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || loading}
            onClick={onRefresh}
          >
            <IconRefresh size={13} />
            重新检测
          </button>
        </div>
      </header>

      <div className="main-body">
        <div className="main-body-inner">
          {bootstrapReport && (
            <div className="group-card">
              <div className="section-inline-head">
                <span className="section-title">本机环境一键初始化结果</span>
                <span className={`status-tag ${bootstrapReport.ok ? "ok" : "warn"}`}>
                  {bootstrapReport.ok ? "本机准备完成" : "部分步骤需关注"}
                </span>
              </div>
              {bootstrapReport.steps.map((s) => (
                <div className="group-row" key={s.id}>
                  <span className="group-row-label">{s.label}</span>
                  <span className={`group-row-value status-tag ${s.ok ? "ok" : "warn"}`}>
                    <span className={`dot ${s.ok ? "running" : "warn"}`} />
                    {s.detail}
                  </span>
                </div>
              ))}
            </div>
          )}

          {!doctor && <div className="group-card"><div className="group-row" role="status">
            {loading ? "正在检查本机环境…" : "暂时无法读取环境检查结果，请重新检测。"}
          </div></div>}
          {doctor && (
            <>
              <div className="group-card">
                <div className="group-row">
                  <span className="group-row-label" role="status">
                    Cabin {version}
                    <span className="group-row-hint" style={{color: "var(--ink-secondary)"}}>
                      {checking ? "正在查询 GitHub…" : release ? `公开版 ${release.version} · ${release.newer ? "有新版本可用" : release.version === version ? "已是最新版本" : "本机版本较新，无需回退"}` : "仅在点击时查询 GitHub，不会自动安装。"}
                    </span>
                  </span>
                  <span className="group-row-value">
                    <button className="btn btn-sm" disabled={checking} onClick={onCheckUpdate}>检查更新</button>
                    {release?.newer && <button className="btn btn-sm btn-primary" onClick={() => onOpenRelease(release.version)}>查看发布页</button>}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">硬件架构与内存</span>
                  <span className="group-row-value mono">
                    {doctor.host_arch} · {doctor.host_memory_gb} GB
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">虚拟化引擎</span>
                  <span className="group-row-value mono">{doctor.tart_version ? `Tart ${doctor.tart_version}` : "未找到可用的 Tart"}</span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">本地系统镜像</span>
                  <span className="group-row-value">
                    {doctor.available_bases.length > 0 ? (
                      <span className="base-chips">
                        {doctor.available_bases.map((b) => (
                          <span className="base-chip" key={b} title={b}>
                            {formatBaseImageLabel(b)}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span>{doctor.inventory_available ? "暂无本地系统镜像" : "暂时无法确认"}</span>
                    )}
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">数据存储目录</span>
                  <span className="group-row-value mono">{doctor.cabin_home}</span>
                </div>
              </div>

              <div>
                <div className="section-head">
                  <span className="section-title">宿主机依赖检查</span>
                  <span className="section-note">
                    {okCount} / {totalCount} 项就绪
                  </span>
                </div>
                <div className="group-card">
                  {doctor.checks.map((c) => {
                    const guiHint = formatCheckHintForGui(c);
                    return (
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
                        {guiHint && (
                          <div className="check-row-hint">
                            <span>{guiHint.text}</span>
                            {guiHint.copyable && onCopyHint && (
                              <button
                                type="button"
                                className="inline-copy-btn"
                                onClick={() => onCopyHint(guiHint.text)}
                                title="复制修复建议"
                                aria-label="复制修复建议"
                              >
                                <IconCopy size={11} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
