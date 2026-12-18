export interface SnapshotRecord {
  tag: string;
  vm_name: string;
  created_at: number;
  note?: string | null;
}

export interface LaunchMode {
  native: boolean;
  isolate_audio: boolean;
  isolate_clipboard: boolean;
}

export interface CabinStatus {
  running_mode?: LaunchMode | null;
  detachable?: boolean;
  window_runtime?: boolean;
  running_pid?: number | null;
  desktop_mode?: LaunchMode | null;
  instance_key: string;
  name: string;
  vm_name: string;
  blueprint: string;
  base_image: string;
  project?: string | null;
  state: string;
  running: boolean;
  cpu: number;
  memory_mb: number;
  disk_size_gb: string;
  disk_quota_gb: number;
  ssh_user: string;
  ip?: string | null;
  vnc_url?: string | null;
  isolate_audio: boolean;
  isolate_clipboard: boolean;
  snapshots: SnapshotRecord[];
  artifacts_dir: string;
  preview_path?: string | null;
  preview_isolated?: boolean;
  preview_unreadable?: boolean;
  preview_id?: string | null;
}

export interface EnvCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
  hint?: string | null;
}

export interface GuestHealth {
  name: string;
  macos_version: string;
  checks: EnvCheck[];
}

export interface NetworkState {
  cabin: string;
  mode: "bridged" | "direct" | "degraded" | "tunnel_missing" | "identity" | "unknown" | "stopped";
  online: boolean;
  host_proxy_port?: number | null;
  summary: string;
}

export interface InboxItem {
  name: string;
  size: number | null;
  modified: number;
}

export interface CabinEvent {
  preview_id?: string;
  ts: number;
  caller: string;
  action: string;
  cabin?: string | null;
  ok: boolean;
  duration_ms: number;
  summary: string;
}

export interface StateChangePayload {
  reason: "registry" | "events" | "runtime" | string;
  latest_event?: CabinEvent | null;
  preview_events?: CabinEvent[];
  failed_previews?: string[];
}

export interface BannerNotice {
  kind: "ok" | "err";
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface McpClientStatus {
  id: string;
  name: string;
  category: string;
  installed: boolean;
  configured: boolean;
  config_path: string;
  supports_auto_config: boolean;
  detail: string;
}

interface CliBuild { version: string; hash: string }

export interface CliDelivery {
  desktop: string;
  installed: CliBuild | null;
  previous: CliBuild | null;
  bundled: CliBuild | null;
  blocked: boolean;
  stale: number | null;
  entry: string;
  usable: boolean;
}

export interface McpProbeResult {
  ok: boolean;
  binary_path: string;
  server_version: string;
  protocol_version: string;
  tool_count: number;
  resource_count: number;
  prompt_count: number;
  latency_ms: number;
  error?: string | null;
}

export interface SkillTargetStatus {
  id: string;
  name: string;
  path: string;
  installed: boolean;
  up_to_date: boolean;
  detail: string;
}

export interface BootstrapStep {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface BootstrapReport {
  ok: boolean;
  steps: BootstrapStep[];
}

export interface DoctorReport {
  cabin_home: string;
  host_arch: string;
  host_memory_gb: number;
  disk_free_gb: number;
  tart_bin: string;
  tart_version: string;
  max_active_cabins: number;
  inventory_available: boolean;
  running_vms: string[];
  available_bases: string[];
  registered_cabins: number;
  checks: EnvCheck[];
}

export interface BlueprintSpec {
  id: string;
  description: string;
  default_cpu: number;
  default_memory_mb: number;
  preferred_bases: string[];
  ssh_user: string;
  default_ssh_key?: string | null;
}

export interface OverviewPayload {
  doctor: DoctorReport;
  cabins: CabinStatus[];
  blueprints: BlueprintSpec[];
  cabin_bin: string;
}

export interface ExecOutput {
  exit_code: number;
  stdout: string;
  stderr: string;
  cwd?: string;
  duration_ms?: number;
}

export interface EmbeddedVncSession {
  ws_url: string;
  username: string;
  password: string;
  ip: string;
}

export interface HostProxyInfo {
  host: string;
  port: number;
}

export interface HostProxySnapshot {
  proxy?: HostProxyInfo | null;
  system_proxy?: HostProxyInfo | null;
  env_proxy?: HostProxyInfo | null;
  system_proxy_enabled: boolean;
  is_loopback: boolean;
  reachable: boolean;
  detected_clients: string[];
}

export interface StartProxyRiskAssessment {
  risk: "none" | "low" | "high";
  blocked: boolean;
  snapshot: HostProxySnapshot;
  reason: string;
  hint?: string | null;
}
