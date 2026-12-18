import cabinIcon from "../cabin-icon.png";
import { IconPlug, IconPlus, IconRefresh, IconShield } from "../Icons";
import type { CabinStatus } from "../types";
import { computeQuotaPct } from "../utils";

export type NavMode =
  | { kind: "cabin"; name: string }
  | { kind: "env" }
  | { kind: "mcp" };

export interface SidebarProps {
  cabins: CabinStatus[];
  nav: NavMode;
  busy: boolean;
  configuredClientsCount: number;
  envOkCount: number;
  envTotal: number;
  canCreate?: boolean;
  inventoryAvailable?: boolean;
  activeCount: number;
  maxActive: number;
  hostMemoryGb?: number | null;
  diskFreeGb?: number | null;
  onSelectNav: (nav: NavMode) => void;
  onRefresh: () => void;
  onOpenCreate: () => void;
}

export function Sidebar({
  cabins,
  nav,
  busy,
  configuredClientsCount,
  envOkCount,
  envTotal,
  canCreate = true,
  inventoryAvailable = true,
  activeCount,
  maxActive,
  hostMemoryGb,
  diskFreeGb,
  onSelectNav,
  onRefresh,
  onOpenCreate,
}: SidebarProps) {
  const quotaPct = computeQuotaPct(activeCount, maxActive);

  return (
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
            disabled={busy}
            onClick={onRefresh}
          >
            <IconRefresh size={14} />
          </button>
          <button
            className="icon-btn"
            title={canCreate ? "新建计算舱" : "准备计算舱环境"}
            onClick={onOpenCreate}
          >
            <IconPlus size={15} />
          </button>
        </div>
      </div>

      <div className="sidebar-scroll">
        <div className="sidebar-section-label">
          <span>计算舱</span>
          <span>{inventoryAvailable ? cabins.length : "—"}</span>
        </div>

        {cabins.length === 0 && (
          <button className="sidebar-empty btn btn-ghost" onClick={() => onSelectNav({ kind: "cabin", name: "" })}>
            {inventoryAvailable ? "开始使用 Cabin" : "查看准备步骤"}
          </button>
        )}

        {cabins.map((c) => {
          const isSelected = nav.kind === "cabin" && nav.name === c.name;
          return (
            <button
              key={c.name}
              className={`sidebar-item ${isSelected ? "active" : ""}`}
              onClick={() => onSelectNav({ kind: "cabin", name: c.name })}
            >
              <span className={`dot ${c.running ? "ok" : "idle"}`} />
              <div className="sidebar-item-meta">
                <div className="sidebar-item-name">{c.name}</div>
                <div className="sidebar-item-sub">
                  {c.cpu}C · {Math.round(c.memory_mb / 1024)}G
                  {c.running ? ` · ${c.ip || "运行中"}` : " · 已停止"}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <button
          className={`nav-row ${nav.kind === "mcp" ? "active" : ""}`}
          onClick={() => onSelectNav({ kind: "mcp" })}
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
          onClick={() => onSelectNav({ kind: "env" })}
        >
          <span className="nav-row-left">
            <IconShield size={14} />
            宿主机环境
          </span>
          <span className={`nav-count ${envOkCount < envTotal ? "warn" : ""}`}>
            {envTotal ? `${envOkCount}/${envTotal}` : "待检查"}
          </span>
        </button>

        <div className="quota-card">
          <div className="quota-row">
            <span>运行配额</span>
            <span>
              {inventoryAvailable ? activeCount : "—"} / {maxActive}
            </span>
          </div>
          <div className="quota-track">
            <div
              className={`quota-fill ${activeCount >= maxActive ? "full" : ""}`}
              style={{ width: `${quotaPct}%` }}
            />
          </div>
          <div className="quota-row">
            <span>内存 {hostMemoryGb ?? "—"} GB</span>
            <span>磁盘余 {diskFreeGb ?? "—"} GB</span>
          </div>
        </div>
      </div>
    </aside>
  );
}
