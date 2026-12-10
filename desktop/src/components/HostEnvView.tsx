import { IconCopy, IconRefresh, IconSparkles } from "../Icons";
import type { BootstrapReport, DoctorReport } from "../types";
import { formatBaseImageLabel } from "../utils";

export interface HostEnvViewProps {
  doctor?: DoctorReport;
  bootstrapReport?: BootstrapReport | null;
  loading: boolean;
  busy: boolean;
  bootstrapping?: boolean;
  onRefresh: () => void;
  onBootstrap: () => void;
  onCopyHint?: (text: string) => void;
}

export function HostEnvView({
  doctor,
  bootstrapReport,
  loading,
  busy,
  bootstrapping = false,
  onRefresh,
  onBootstrap,
  onCopyHint,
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
                  {bootstrapReport.ok ? "全部就绪" : "部分步骤需关注"}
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

          {doctor && (
            <>
              <div className="group-card">
                <div className="group-row">
                  <span className="group-row-label">硬件架构与内存</span>
                  <span className="group-row-value mono">
                    {doctor.host_arch} · {doctor.host_memory_gb} GB
                  </span>
                </div>
                <div className="group-row">
                  <span className="group-row-label">虚拟化引擎</span>
                  <span className="group-row-value mono">Tart {doctor.tart_version}</span>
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
                      <span style={{ color: "var(--text-tertiary)" }}>暂无本地系统镜像</span>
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
                  {doctor.checks.map((c) => (
                    <div className="group-row" key={c.id}>
                      <span className="group-row-label">
                        {c.label}
                        {c.hint && (
                          <span className="group-row-hint">
                            {c.hint}
                            {onCopyHint && (
                              <button
                                type="button"
                                className="inline-copy-btn"
                                onClick={() => onCopyHint(c.hint!)}
                                title="复制修复建议"
                              >
                                <IconCopy size={11} />
                              </button>
                            )}
                          </span>
                        )}
                      </span>
                      <span
                        className={`group-row-value status-tag ${
                          c.status === "ok" ? "ok" : c.status === "warn" ? "warn" : "err"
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
                        {c.detail}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
