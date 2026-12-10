export interface EnvCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "error" | string;
  detail: string;
  hint?: string | null;
}

export interface GuestHealth {
  name: string;
  macos_version: string;
  checks: EnvCheck[];
}

export interface DoctorReport {
  cabin_home: string;
  host_arch: string;
  host_memory_gb: number;
  disk_free_gb: number;
  tart_bin: string;
  tart_version: string;
  max_active_cabins: number;
  running_vms: string[];
  available_bases: string[];
  registered_cabins: number;
  checks: EnvCheck[];
}

export interface SnapshotRecord {
  tag: string;
  vm_name: string;
  created_at: number;
  note?: string | null;
}

export interface CabinStatus {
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
  ip?: string | null;
  vnc_url?: string | null;
  isolate_audio: boolean;
  isolate_clipboard: boolean;
  snapshots: SnapshotRecord[];
  artifacts_dir: string;
  preview_path?: string | null;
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
}

export interface ExecOutput {
  exit_code: number;
  stdout: string;
  stderr: string;
}

export interface EmbeddedVncSession {
  ws_url: string;
  username: string;
  password: string;
  ip: string;
}
