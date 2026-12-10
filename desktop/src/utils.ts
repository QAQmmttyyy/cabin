/** 校验计算舱或快照名称（与 cabin-core::config::validate_name 规则保持完全一致） */
export function validateCabinName(raw: string, existingNames: string[] = []): string | null {
  const name = raw.trim();
  if (!name) return null;
  if (name.length > 48) return "名称最长 48 个字符";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) {
    return "仅支持字母、数字、连字符 (-) 和下划线 (_)，且须以字母或数字开头";
  }
  if (existingNames.includes(name)) {
    return `已存在名为 "${name}" 的计算舱`;
  }
  return null;
}

/** 缩短冗长 OCI 镜像名以保证下拉框与标签可读，完整名仍保留为值与 title */
export function formatBaseImageLabel(name: string): string {
  const atIdx = name.indexOf("@sha256:");
  if (atIdx !== -1) {
    const repo = name.slice(0, atIdx);
    const shortHash = name.slice(atIdx + 8, atIdx + 16);
    const tail = repo.split("/").pop() || repo;
    return `${tail} (${shortHash})`;
  }
  if (name.includes("/")) {
    const parts = name.split("/");
    return parts[parts.length - 1] || name;
  }
  return name;
}

export function formatTime(epochSecs: number): string {
  if (!epochSecs) return "—";
  return new Date(epochSecs * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function callerLabel(caller: string): string {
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

export function computeQuotaPct(activeCount: number, maxActive: number): number {
  const safeMax = Math.max(1, maxActive);
  return Math.max(0, Math.min(100, Math.round((activeCount / safeMax) * 100)));
}
