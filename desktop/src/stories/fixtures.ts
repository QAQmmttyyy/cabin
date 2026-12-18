import type {
  BlueprintSpec,
  BootstrapReport,
  CabinEvent,
  CabinStatus,
  DoctorReport,
  GuestHealth,
  McpClientStatus,
  McpProbeResult,
  NetworkState,
  SkillTargetStatus,
} from "../types";
import type { TerminalEntry } from "../components/CabinWorkspace";

/** 模拟 16:10 舱内桌面预览 SVG Data URL（零外网依赖，Storybook 离线秒开） */
export const MOCK_DESKTOP_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1f2937"/>
          <stop offset="50%" stop-color="#111827"/>
          <stop offset="100%" stop-color="#0f172a"/>
        </linearGradient>
      </defs>
      <rect width="1440" height="900" fill="url(#bg)"/>
      <rect x="0" y="0" width="1440" height="28" fill="rgba(0,0,0,0.45)"/>
      <text x="20" y="19" fill="#e5e7eb" font-family="-apple-system,sans-serif" font-size="13">Finder   File   Edit   View   Go   Window   Help</text>
      <text x="1280" y="19" fill="#e5e7eb" font-family="-apple-system,sans-serif" font-size="13">macOS 15.7.7</text>
      <rect x="180" y="96" width="1080" height="660" rx="14" fill="#ffffff" opacity="0.96"/>
      <rect x="180" y="96" width="1080" height="40" rx="14" fill="#f3f4f6"/>
      <circle cx="206" cy="116" r="6" fill="#ef4444"/>
      <circle cx="226" cy="116" r="6" fill="#f59e0b"/>
      <circle cx="246" cy="116" r="6" fill="#22c55e"/>
      <text x="640" y="121" fill="#4b5563" font-family="-apple-system,sans-serif" font-size="13">google.com — Cabin Isolated Browser</text>
      <text x="240" y="210" fill="#111827" font-family="-apple-system,sans-serif" font-size="26" font-weight="600">Isolated macOS Compute Cabin</text>
      <text x="240" y="250" fill="#6b7280" font-family="-apple-system,sans-serif" font-size="16">1440×900 · 音频/剪贴板/键鼠均与宿主机硬件隔离 · 外网正常</text>
      <rect x="440" y="832" width="560" height="54" rx="16" fill="rgba(255,255,255,0.22)"/>
    </svg>`
  );

export const MOCK_BLUEPRINTS: BlueprintSpec[] = [
  {
    id: "macos-gui-audio",
    description: "桌面应用与音频测试隔离舱（含 BlackHole 虚拟声卡）",
    default_cpu: 2,
    default_memory_mb: 4096,
    preferred_bases: ["chatfly-e2e-gold", "flyagent-gold"],
    ssh_user: "admin",
    default_ssh_key: "~/.ssh/chatfly_e2e_ed25519",
  },
  {
    id: "macos-dev",
    description: "通用 macOS 隔离研发舱",
    default_cpu: 4,
    default_memory_mb: 6144,
    preferred_bases: ["flyagent-gold", "chatfly-e2e-gold"],
    ssh_user: "admin",
    default_ssh_key: "~/.ssh/chatfly_e2e_ed25519",
  },
];

export const MOCK_CABIN_RUNNING: CabinStatus = {
  instance_key: 'example',
  running_pid: 42,
  name: "chatfly-dev",
  vm_name: "cabin-chatfly-dev",
  blueprint: "macos-gui-audio",
  base_image: "chatfly-e2e-gold",
  project: "chatfly",
  state: "running",
  running: true,
  running_mode: { native: false, isolate_audio: true, isolate_clipboard: true },
  ip: "192.168.64.43",
  cpu: 2,
  memory_mb: 4096,
  disk_size_gb: "36.5",
  disk_quota_gb: 50,
  ssh_user: "admin",
  vnc_url: "vnc://admin@192.168.64.43:5900",
  isolate_audio: true,
  isolate_clipboard: true,
  artifacts_dir: "/Users/demo/.cabin/artifacts/chatfly-dev",
  snapshots: [
    {
      tag: "clean-base",
      vm_name: "cabin-snap-chatfly-dev--clean-base",
      created_at: 1765368000,
      note: "安装完依赖与 E2E 驱动后的干净基线",
    },
    {
      tag: "pre-release-v1",
      vm_name: "cabin-snap-chatfly-dev--pre-release-v1",
      created_at: 1765375200,
      note: "发布前全量 E2E 通过存档",
    },
  ],
};

export const MOCK_CABIN_STOPPED: CabinStatus = {
  ...MOCK_CABIN_RUNNING,
  name: "flyagent-dev",
  vm_name: "cabin-flyagent-dev",
  blueprint: "macos-dev",
  base_image: "flyagent-gold",
  project: "flyagent",
  state: "stopped",
  running: false,
  running_mode: null,
  ip: null,
  vnc_url: null,
  disk_size_gb: "28.4",
  disk_quota_gb: 50,
  artifacts_dir: "/Users/demo/.cabin/artifacts/flyagent-dev",
  snapshots: [],
};

export const MOCK_NET_ONLINE: NetworkState = {
  cabin: "chatfly-dev",
  mode: "bridged",
  online: true,
  host_proxy_port: 7890,
  summary: "外网正常 · 代理 :7890",
};

export const MOCK_NET_DEGRADED: NetworkState = {
  cabin: "chatfly-dev",
  mode: "degraded",
  online: false,
  host_proxy_port: 7890,
  summary: "尚未连通舱内代理端口 :7890",
};

export const MOCK_EVENTS: CabinEvent[] = [
  {
    ts: 1765378413,
    caller: "mcp",
    action: "cabin_screenshot",
    cabin: "chatfly-dev",
    ok: true,
    duration_ms: 385,
    summary: "截取桌面视觉画面（165 KB JPEG）",
  },
  {
    ts: 1765378380,
    caller: "mcp",
    action: "cabin_exec",
    cabin: "chatfly-dev",
    ok: true,
    duration_ms: 48,
    summary: "$ cargo test --workspace (exit=0)",
  },
  {
    ts: 1765378205,
    caller: "supervisor",
    action: "network_auto_heal",
    cabin: "chatfly-dev",
    ok: true,
    duration_ms: 612,
    summary: "外网正常 · 代理 :7890",
  },
  {
    ts: 1765378100,
    caller: "cli",
    action: "snapshot",
    cabin: "chatfly-dev",
    ok: true,
    duration_ms: 2140,
    summary: "创建快照 pre-release-v1",
  },
];

export const MOCK_GUEST_HEALTH: GuestHealth = {
  name: "chatfly-dev",
  macos_version: "15.7.7",
  checks: [
    { id: "outer_net", label: "外网连通性 (Google)", status: "ok", detail: "已就绪" },
    { id: "vnc", label: "屏幕共享 (VNC 5900)", status: "ok", detail: "已就绪" },
    { id: "git", label: "Git", status: "ok", detail: "2.39.5" },
    { id: "node", label: "Node.js", status: "ok", detail: "v24.22.2" },
    { id: "rust", label: "Rust 工具链", status: "ok", detail: "1.99.1" },
    {
      id: "pi",
      label: "舱内 Agent (pi)",
      status: "warn",
      detail: "未安装",
      hint: "npm i -g @earendil-works/pi-coding-agent",
    },
    { id: "blackhole", label: "BlackHole 2ch 虚拟声卡", status: "ok", detail: "已就绪" },
    { id: "audio_ctl", label: "SwitchAudioSource", status: "ok", detail: "已就绪" },
  ],
};

export const MOCK_TERM_ENTRIES: TerminalEntry[] = [
  {
    id: 1,
    cwd: "~",
    command: "cd ~/projects/chatfly && ls -la",
    output: {
      exit_code: 0,
      cwd: "~/projects/chatfly",
      duration_ms: 42,
      stdout:
        "drwxr-xr-x  14 admin  staff    448 Dec 10 23:10 .\n-rw-r--r--   1 admin  staff   1204 Dec 10 22:05 Cargo.toml\ndrwxr-xr-x   8 admin  staff    256 Dec 10 22:18 desktop\ndrwxr-xr-x   5 admin  staff    160 Dec 10 22:18 scripts",
      stderr: "",
    },
  },
  {
    id: 2,
    cwd: "~/projects/chatfly",
    command: "curl -sI https://www.google.com | head -n 2",
    output: {
      exit_code: 0,
      cwd: "~/projects/chatfly",
      duration_ms: 318,
      stdout: "HTTP/1.1 200 Connection established\nHTTP/2 200",
      stderr: "",
    },
  },
  {
    id: 3,
    cwd: "~/projects/chatfly",
    command: "cat /nonexistent",
    output: {
      exit_code: 1,
      cwd: "~/projects/chatfly",
      duration_ms: 39,
      stdout: "",
      stderr: "cat: /nonexistent: No such file or directory",
    },
  },
];

export const MOCK_MCP_CLIENTS: McpClientStatus[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    category: "CLI Agent",
    installed: true,
    configured: true,
    config_path: "/Users/demo/.claude.json",
    supports_auto_config: true,
    detail: "通过 stdio MCP 接入全部计算舱工具、桌面视觉截屏与资源订阅",
  },
  {
    id: "cursor",
    name: "Cursor",
    category: "AI IDE",
    installed: true,
    configured: false,
    config_path: "/Users/demo/.cursor/mcp.json",
    supports_auto_config: true,
    detail: "写入 ~/.cursor/mcp.json 后，Composer / Agent 可直接调度计算舱",
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    category: "桌面应用",
    installed: false,
    configured: false,
    config_path:
      "/Users/demo/Library/Application Support/Claude/claude_desktop_config.json",
    supports_auto_config: true,
    detail: "标准 macOS MCP 配置，重启 Claude Desktop 生效",
  },
  {
    id: "codex",
    name: "Codex",
    category: "CLI Agent",
    installed: false,
    configured: false,
    config_path: "/Users/demo/.codex/config.toml",
    supports_auto_config: true,
    detail: "自动写入 ~/.codex/config.toml 的 [mcp_servers.cabin] 段落",
  },
];

export const MOCK_SKILL_TARGETS: SkillTargetStatus[] = [
  {
    id: "agents-standard",
    name: "通用 Agent Skills 目录",
    path: "/Users/demo/.agents/skills/cabin/SKILL.md",
    installed: true,
    up_to_date: true,
    detail: "Open Agent Skills 通用路径（Claude Code / Codex / OpenCode / Pi 等跨工具共享）",
  },
  {
    id: "claude-skills",
    name: "Claude Code Skills",
    path: "/Users/demo/.claude/skills/cabin/SKILL.md",
    installed: false,
    up_to_date: false,
    detail: "Claude Code 用户级自定义技能目录",
  },
  {
    id: "pi-skills",
    name: "Pi Agent Skills",
    path: "/Users/demo/.pi/agent/skills/cabin/SKILL.md",
    installed: true,
    up_to_date: false,
    detail: "Pi 编码代理本地技能目录",
  },
];

export const MOCK_BOOTSTRAP_REPORT: BootstrapReport = {
  ok: true,
  steps: [
    {
      id: "home_dirs",
      label: "初始化 Cabin 本地数据与收件箱目录",
      ok: true,
      detail: "/Users/demo/.cabin",
    },
    {
      id: "ssh_key",
      label: "免密 SSH 私钥",
      ok: true,
      detail: "已就绪（/Users/demo/.ssh/chatfly_e2e_ed25519）",
    },
    {
      id: "skill",
      label: "安装通用 Cabin Agent Skill",
      ok: true,
      detail: "/Users/demo/.agents/skills/cabin/SKILL.md",
    },
    {
      id: "cli",
      label: "CLI 与本地 MCP 服务入口",
      ok: true,
      detail: "已就绪（/Users/demo/.local/bin/cabin）",
    },
  ],
};

export const MOCK_MCP_PROBE_OK: McpProbeResult = {
  ok: true,
  binary_path: "/Users/demo/.local/bin/cabin",
  server_version: "0.2.1",
  protocol_version: "2025-03-26",
  tool_count: 16,
  resource_count: 4,
  prompt_count: 2,
  latency_ms: 68,
  error: null,
};

export const MOCK_MCP_PROBE_ERR: McpProbeResult = {
  ok: false,
  binary_path: "/Users/demo/.local/bin/cabin",
  server_version: "",
  protocol_version: "",
  tool_count: 0,
  resource_count: 0,
  prompt_count: 0,
  latency_ms: 12,
  error: "无法启动 MCP 进程：未找到可执行文件 ~/.local/bin/cabin",
};

export const MOCK_DOCTOR_OK: DoctorReport = {
  cabin_home: "/Users/demo/.cabin",
  host_arch: "aarch64",
  host_memory_gb: 16,
  disk_free_gb: 145,
  tart_bin: "/Users/demo/.local/bin/tart",
  tart_version: "2.43.0",
  max_active_cabins: 1,
  inventory_available: true,
  running_vms: ["cabin-chatfly-dev"],
  available_bases: [
    "chatfly-e2e-gold",
    "flyagent-gold",
    "ghcr.io/cirruslabs/macos-sequoia-base:latest",
  ],
  registered_cabins: 2,
  checks: [
    { id: "arch", label: "Apple Silicon 虚拟化", status: "ok", detail: "架构 aarch64 · 宿主机内存 16 GB" },
    { id: "tart", label: "Tart 虚拟化底座", status: "ok", detail: "v2.43.0 (/Users/demo/.local/bin/tart)" },
    { id: "ssh_scp", label: "SSH / SCP 通信通道", status: "ok", detail: "系统 ssh 与 scp 均可用" },
    { id: "ssh_key", label: "默认免密登录私钥", status: "ok", detail: "/Users/demo/.ssh/chatfly_e2e_ed25519" },
    { id: "screen_sharing", label: "原生屏幕共享（人工接管）", status: "ok", detail: "macOS Screen Sharing.app 就绪" },
    { id: "base_images", label: "本地系统镜像", status: "ok", detail: "已就绪 3 个可用镜像" },
    { id: "disk_space", label: "宿主机可用磁盘空间", status: "ok", detail: "剩余 145 GB" },
    { id: "cabin_cli", label: "CLI 与 MCP 服务入口", status: "ok", detail: "已安装，支持标准 MCP 协议接入任意 Agent" },
  ],
};

export const MOCK_DOCTOR_DEGRADED: DoctorReport = {
  ...MOCK_DOCTOR_OK,
  disk_free_gb: 12,
  available_bases: [],
  checks: [
    ...MOCK_DOCTOR_OK.checks.slice(0, 5),
    {
      id: "base_images",
      label: "本地系统镜像",
      status: "error",
      detail: "尚未拉取任何 macOS 系统镜像",
      hint: "tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest",
    },
    {
      id: "disk_space",
      label: "宿主机可用磁盘空间",
      status: "warn",
      detail: "剩余 12 GB",
      hint: "建议保持至少 20 GB 空闲空间以保障快照与构建流畅",
    },
    MOCK_DOCTOR_OK.checks[7],
  ],
};
