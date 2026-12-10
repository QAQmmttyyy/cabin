import { IconRefresh } from "../Icons";
import type { DoctorReport } from "../types";
import { formatBaseImageLabel } from "../utils";

export interface HostEnvViewProps {
  doctor: DoctorReport | null;
  loading: boolean;
  busy: boolean;
  onRefresh: () => void;
}

export function HostEnvView({ doctor, loading, busy, onRefresh }: HostEnvViewProps) {
  const envOkCount = doctor?.checks.filter((c) => c.status === "ok").length ?? 0;
  const envTotal = doctor?.checks.length ?? 0;

  return (
    <>
      <header className="topbar">
        <div className="topbar-title-wrap">
          <h1 className="topbar-title">宿主机运行环境</h1>
          <div className="topbar-sub">
            虚拟化底座、可用底座镜像与宿主机硬件依赖
          </div>
        </div>
        <div className="topbar-actions">
          <button className="btn" disabled={busy} onClick={onRefresh}>
            <IconRefresh size={13} /> 重新检测
          </button>
        </div>
      </header>

      <div className="main-body">
        {doctor ? (
          <div className="main-body-inner">
            <div className="group-card">
              <div className="group-row">
                <span className="group-row-label">硬件架构与内存</span>
                <span className="group-row-value">
                  {doctor.host_arch} · {doctor.host_memory_gb ?? "?"} GB
                </span>
              </div>
              <div className="group-row">
                <span className="group-row-label">虚拟化引擎</span>
                <span className="group-row-value mono">
                  Tart {doctor.tart_version ?? "未安装"}
                </span>
              </div>
              <div className="group-row">
                <span className="group-row-label">可用底座镜像</span>
                <div className="group-row-value">
                  {doctor.available_bases.length === 0 ? (
                    <span style={{ color: "var(--ink-tertiary)" }}>暂无可用底座</span>
                  ) : (
                    <div className="base-chips">
                      {doctor.available_bases.map((b) => (
                        <span key={b} className="base-chip" title={b}>
                          {formatBaseImageLabel(b)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="group-row">
                <span className="group-row-label">数据存储目录</span>
                <span className="group-row-value mono">{doctor.cabin_home}</span>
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
                {doctor.checks.map((ck) => (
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
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="empty-stage">
            <p>{loading ? "正在加载宿主机状态…" : "未能读取宿主机信息"}</p>
          </div>
        )}
      </div>
    </>
  );
}
