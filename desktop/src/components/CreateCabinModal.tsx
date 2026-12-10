import { useEffect, useState } from "react";
import type { BlueprintSpec } from "../types";
import { formatBaseImageLabel, validateCabinName } from "../utils";

export interface CreateCabinFormValues {
  name: string;
  blueprint: string;
  base_image: string | null;
  cpu: number;
  memory_mb: number;
  project: string | null;
  isolate_audio: boolean;
  isolate_clipboard: boolean;
}

export interface CreateCabinModalProps {
  open: boolean;
  blueprints: BlueprintSpec[];
  availableBases: string[];
  existingNames: string[];
  busy?: boolean;
  initialName?: string;
  onClose: () => void;
  onSubmit: (values: CreateCabinFormValues) => void;
}

export function CreateCabinModal({
  open,
  blueprints,
  availableBases,
  existingNames,
  busy = false,
  initialName = "",
  onClose,
  onSubmit,
}: CreateCabinModalProps) {
  const defaultBp = blueprints[0];
  const [name, setName] = useState(initialName);
  const [blueprint, setBlueprint] = useState(defaultBp?.id ?? "macos-gui-audio");
  const [baseImage, setBaseImage] = useState("");
  const [cpu, setCpu] = useState(String(defaultBp?.default_cpu ?? 2));
  const [mem, setMem] = useState(String(defaultBp?.default_memory_mb ?? 4096));
  const [project, setProject] = useState("");
  const [isoAudio, setIsoAudio] = useState(true);
  const [isoClipboard, setIsoClipboard] = useState(true);

  useEffect(() => {
    if (open) {
      setName(initialName);
    }
  }, [open, initialName]);

  if (!open) return null;

  const nameError = validateCabinName(name, existingNames);
  const noBaseAvailable = availableBases.length === 0;
  const canSubmit = !busy && !!name.trim() && !nameError && !noBaseAvailable;

  function handleBlueprintChange(nextId: string) {
    setBlueprint(nextId);
    const spec = blueprints.find((b) => b.id === nextId);
    if (spec) {
      setCpu(String(spec.default_cpu));
      setMem(String(spec.default_memory_mb));
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>新建隔离计算舱</h2>
          <p>基于 APFS 写时复制秒级克隆，默认 1440×900 与硬件全隔离</p>
        </div>

        <div className="modal-body">
          {noBaseAvailable && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                background: "#fffbeb",
                border: "1px solid rgba(180, 83, 9, 0.24)",
                color: "#92400e",
                fontSize: 12,
              }}
            >
              宿主机尚无可用底座镜像。请先在终端拉取官方镜像：
              <div className="mono" style={{ marginTop: 4 }}>
                tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest
              </div>
            </div>
          )}

          <div className="field">
            <label>名称</label>
            <input
              className="input"
              placeholder="例如 flyagent-dev 或 traybox-qa"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {nameError ? (
              <span className="field-error">{nameError}</span>
            ) : (
              <span className="field-hint">
                字母或数字开头，支持连字符与下划线
              </span>
            )}
          </div>

          <div className="field-grid">
            <div className="field">
              <label>配方</label>
              <select
                className="input"
                value={blueprint}
                onChange={(e) => handleBlueprintChange(e.target.value)}
              >
                {blueprints.map((bp) => (
                  <option key={bp.id} value={bp.id}>
                    {bp.id}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>底座镜像（留空自动匹配）</label>
              <select
                className="input"
                value={baseImage}
                onChange={(e) => setBaseImage(e.target.value)}
                disabled={noBaseAvailable}
              >
                <option value="">自动匹配推荐底座</option>
                {availableBases.map((b) => (
                  <option key={b} value={b} title={b}>
                    {formatBaseImageLabel(b)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>CPU 核数</label>
              <input
                className="input"
                type="number"
                min={1}
                max={8}
                value={cpu}
                onChange={(e) => setCpu(e.target.value)}
              />
            </div>
            <div className="field">
              <label>内存 (MB)</label>
              <input
                className="input"
                type="number"
                min={2048}
                step={1024}
                value={mem}
                onChange={(e) => setMem(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label>关联项目（可选）</label>
            <input
              className="input"
              placeholder="例如 chatfly / flyagent"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            />
          </div>

          <label className="check-row">
            <input
              type="checkbox"
              checked={isoAudio}
              onChange={(e) => setIsoAudio(e.target.checked)}
            />
            隔离音频（舱内声音与虚拟声卡不干扰宿主机）
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={isoClipboard}
              onChange={(e) => setIsoClipboard(e.target.checked)}
            />
            隔离剪贴板（舱内复制粘贴不污染宿主机剪贴板）
          </label>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() =>
              onSubmit({
                name: name.trim(),
                blueprint,
                base_image: baseImage.trim() || null,
                cpu: Number(cpu) || 2,
                memory_mb: Number(mem) || 4096,
                project: project.trim() || null,
                isolate_audio: isoAudio,
                isolate_clipboard: isoClipboard,
              })
            }
          >
            {busy ? "克隆创建中…" : "创建计算舱"}
          </button>
        </div>
      </div>
    </div>
  );
}
