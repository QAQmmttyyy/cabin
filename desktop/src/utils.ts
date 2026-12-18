import type { DoctorReport, StartProxyRiskAssessment } from "./types";

export function firstRunStep(report?: DoctorReport) {
  if (!report?.checks.length) return "unknown";
  const check = (id: string) => report.checks.find(c => c.id === id);
  if (check("arch")?.status === "error") return "blocked";
  if (check("tart")?.status !== "ok") return "engine";
  if (!report.inventory_available) return "inventory";
  if (report.checks.some(c => c.status === "error" && c.id !== "base_images")) return "blocked";
  if (check("ssh_key")?.status !== "ok") return "key";
  return report.available_bases.length ? "ready" : "image";
}

/** 校验计算舱名称是否符合核心层规范 */
export function validateCabinName(raw: string, existingNames: string[]): string | null {
  const name = raw.trim();
  if (!name) return null;
  if (name.length > 48) return "名称最长 48 个字符";
  if (!/^[a-zA-Z0-9]/.test(name)) return "必须以字母或数字开头";
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) return "仅支持字母、数字、连字符 (-) 与下划线 (_)";
  const duplicate = existingNames.find(n => n.toLowerCase() === name.toLowerCase());
  if (duplicate) return `计算舱 "${duplicate}" 已存在，名称不区分大小写`;
  return null;
}

/** 格式化系统镜像展示名，避免超长 OCI digest 撑破布局 */
export function formatBaseImageLabel(raw: string): string {
  if (!raw) return "";
  const noDigest = raw.includes("@sha256:")
    ? `${raw.split("@sha256:")[0]} (${raw.split("@sha256:")[1].slice(0, 8)})`
    : raw;
  const parts = noDigest.split("/");
  return parts.length > 2 ? parts[parts.length - 1] : noDigest;
}

/** 将后端磁盘占用与配额格式化为清晰可读的容量展示 */
export function formatDiskUsage(diskSizeGb?: string | null, diskQuotaGb?: number | null): string {
  const num = Number.parseFloat((diskSizeGb || "").trim());
  const hasUsed = Number.isFinite(num) && num > 0;
  const usedStr = hasUsed ? (num % 1 === 0 ? `${num.toFixed(0)}` : `${num.toFixed(1)}`) : null;
  if (usedStr && diskQuotaGb && diskQuotaGb > 0) {
    return `${usedStr} / ${diskQuotaGb} GB`;
  }
  if (usedStr) return `${usedStr} GB`;
  if (diskQuotaGb && diskQuotaGb > 0) return `配额 ${diskQuotaGb} GB`;
  return "计算中";
}

/** 将内部模板 ID 映射为人类一眼能懂的场景标题与说明 */
export function getScenarioDisplay(blueprintId: string): {
  title: string;
  badge?: string;
  summary: string;
} {
  if (blueprintId === "macos-gui-audio") {
    return {
      title: "桌面应用与音频测试",
      badge: "推荐",
      summary: "2 核 · 4 GB · 内置虚拟声卡，适合桌面 App、GUI 与全真音频 E2E",
    };
  }
  if (blueprintId === "macos-dev") {
    return {
      title: "通用代码研发",
      summary: "4 核 · 6 GB · 适合后端编译、脚本实验与高风险依赖测试",
    };
  }
  return {
    title: blueprintId,
    summary: "独立隔离 macOS 计算环境",
  };
}

// The desktop and CLI can be upgraded independently. Never recommend an
// unguarded install from an older CLI that still teaches fixed cache paths.
function skillInstallCommand(bin: string): string {
  const cli = /^[a-zA-Z0-9_./-]+$/.test(bin) ? bin : `'${bin.replaceAll("'", "'\\''")}'`;
  return `${cli} skill show | grep -F 'cabin screen <name> --json' | grep -Fq preview_path && ${cli} skill install`;
}

/** 生成「一键复制给任意外部 AI Agent 自动配置 Cabin MCP + Skill」的引导 Prompt */
export function buildAgentSetupPrompt(cabinBin: string): string {
  return [
    "请帮我把本机的 Cabin（独立隔离 macOS 计算舱引擎）接入你的 MCP 工具并安装 Cabin Skill：",
    "",
    "1. 将以下本地 stdio MCP Server 写入你的 MCP 配置文件（保留原有其他 MCP 配置）：",
    "```json",
    JSON.stringify(
      {
        mcpServers: {
          cabin: {
            command: cabinBin,
            args: ["mcp"],
          },
        },
      },
      null,
      2
    ),
    "```",
    `2. 先备份定制指南，安装会覆盖已有指南。完整执行版本检查和安装命令：\`${skillInstallCommand(cabinBin)}\`。若失败请停止，升级 CLI 并重启 MCP，或在新版 Cabin 桌面端一键安装 Skill。截图只读取本次成功响应的 preview_path。`,
    `3. 执行 \`${cabinBin} doctor\` 或调用 MCP 工具 \`cabin_doctor\` / \`cabin_list\` 验证通信畅通，并向我汇报当前可用的隔离计算舱状态。`,
  ].join("\n");
}

/** 生成专门用于安装/学习 Cabin Skill 的 Prompt（适合支持 Agent Skills 的任意 Agent） */
export function buildSkillSetupPrompt(cabinBin: string): string {
  return [
    "请为当前环境安装并启用本机的 Cabin Agent Skill：",
    `1. 先备份定制指南，安装会覆盖已有指南。完整执行版本检查和安装命令：\`${skillInstallCommand(cabinBin)}\`（如需自定义目录，可追加 \`--dir <你的技能目录>/cabin\`）。`,
    "2. 若失败请停止，升级 CLI 并重启 MCP，或在新版 Cabin 桌面端一键安装 SKILL.md。截图只读取本次成功响应的 preview_path。",
    "3. 今后当我要求「建隔离舱」「在隔离环境跑测试」「别抢我鼠标/音频」「快照回滚」时，优先按该 Skill 调用 Cabin MCP 或 CLI 完成。",
  ].join("\n");
}

/** 格式化 Unix 秒时间戳为简洁中文时间 */
export function formatTime(unixSec: number): string {
  if (!unixSec) return "";
  return new Date(unixSec * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** 审计通道调用方可读标签 */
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

/** 计算活跃配额进度条百分比（0~100 钳位） */
export function computeQuotaPct(activeCount: number, maxActive: number): number {
  if (maxActive <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((activeCount / maxActive) * 100)));
}

/** 判断后端错误是否为宿主机代理保护拦截 */
export function isProxyStartupBlockedError(err: unknown): boolean {
  const msg = String(err || "");
  return (
    msg.includes("宿主机代理保护阻止启动") ||
    msg.includes("allow-proxy-risk") ||
    msg.includes("allow_proxy_risk")
  );
}

/** 构造面向桌面用户的宿主机代理风险确认弹窗文案（不暴露 CLI/MCP 参数术语） */
export function buildProxyStartConfirm(
  cabinName: string,
  assessment?: StartProxyRiskAssessment | null,
  switchFromCabin?: string | null,
  restart = false
): {
  title: string;
  description: string;
  detail: string;
  confirmLabel: string;
} {
  const proxy = assessment?.snapshot.proxy;
  const endpoint = proxy ? `（${proxy.host}:${proxy.port}）` : "";
  const action = restart ? "重启" : "启动";

  const detailParts: string[] = [];
  if (switchFromCabin) {
    detailParts.push(
      `将先停止「${switchFromCabin}」，正在运行的任务会中断。请先保存工作。`
    );
  }
  if (restart) detailParts.push("重启会中断正在运行的任务。请先保存工作。");
  detailParts.push("可以稍后重试。如果只需离线操作，也可以继续。不会更改这台 Mac 的代理设置。");

  return {
    title: `继续${action}「${cabinName}」？`,
    description: `暂时无法连接这台 Mac 配置的代理${endpoint}。计算舱可能无法访问外网。`,
    detail: detailParts.join("\n"),
    confirmLabel: switchFromCabin ? "停止旧舱并启动" : restart ? "仍要重启" : "仍要启动",
  };
}
