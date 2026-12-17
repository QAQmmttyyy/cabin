import { useEffect, useState } from "react";
import type { BlueprintSpec } from "../types";
import {
  formatBaseImageLabel,
  getScenarioDisplay,
  validateCabinName,
} from "../utils";
import { CabinSelect } from "./CabinSelect";

export interface CreateCabinFormValues {
  name: string;
  blueprint: string;
  baseImage: string;
  cpu: number;
  memoryMb: number;
  project: string;
  isolateAudio: boolean;
  isolateClipboard: boolean;
}

export interface CreateCabinModalProps {
  open: boolean;
  blueprints: BlueprintSpec[];
  availableBases: string[];
  existingNames: string[];
  initialName?: string;
  initialAdvancedOpen?: boolean;
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (values: CreateCabinFormValues) => void;
}

export function CreateCabinModal({
  open,
  blueprints,
  availableBases,
  existingNames,
  initialName = "",
  initialAdvancedOpen = false,
  submitting = false,
  onClose,
  onSubmit,
}: CreateCabinModalProps) {
  const [name, setName] = useState(initialName);
  const [blueprint, setBlueprint] = useState("macos-gui-audio");
  const [baseImage, setBaseImage] = useState("");
  const [cpu, setCpu] = useState(2);
  const [memoryMb, setMemoryMb] = useState(4096);
  const [project, setProject] = useState("");
  const [isolateAudio, setIsolateAudio] = useState(true);
  const [isolateClipboard, setIsolateClipboard] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(initialAdvancedOpen);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setBlueprint("macos-gui-audio");
      setBaseImage("");
      setCpu(2);
      setMemoryMb(4096);
      setProject("");
      setIsolateAudio(true);
      setIsolateClipboard(true);
      setShowAdvanced(initialAdvancedOpen);
    }
  }, [open, initialName, initialAdvancedOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const nameError = validateCabinName(name, existingNames);
  const noBases = availableBases.length === 0;
  const canSubmit = !submitting && !!name.trim() && !nameError && !noBases;

  const baseOptions = [
    {
      value: "",
      label: "自动匹配最佳系统镜像（推荐）",
      description: availableBases[0]
        ? `当前将优先使用 ${formatBaseImageLabel(availableBases[0])}`
        : undefined,
    },
    ...availableBases.map((b) => ({
      value: b,
      label: formatBaseImageLabel(b),
      description: b !== formatBaseImageLabel(b) ? b : undefined,
    })),
  ];

  const handleSelectScenario = (id: string) => {
    setBlueprint(id);
    const bp = blueprints.find((b) => b.id === id);
    if (bp) {
      setCpu(bp.default_cpu);
      setMemoryMb(bp.default_memory_mb);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => !submitting && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-cabin-title"
    >
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title" id="create-cabin-title">
            新建隔离计算舱
          </div>
          <div className="modal-sub">
            秒级克隆独立 macOS 系统，键鼠、屏幕、音频与剪贴板默认与宿主机完全隔离
          </div>
        </div>

        <div className="modal-body">
          {noBases && (
            <div className="modal-warn">
              当前宿主机还没有可用的 macOS 系统镜像。请先在终端执行{" "}
              <code>tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest</code> 拉取官方镜像后再创建。
            </div>
          )}

          <div className="field">
            <label>计算舱名称</label>
            <input
              className={`input ${nameError ? "input-error" : ""}`}
              placeholder="例如 flyagent-dev 或 traybox-qa"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
            {nameError ? (
              <div className="field-error">{nameError}</div>
            ) : (
              <div className="field-hint">字母或数字开头，支持连字符 (-) 与下划线 (_)</div>
            )}
          </div>

          <div className="field">
            <label>使用场景</label>
            <div className="scenario-grid">
              {blueprints.map((b) => {
                const info = getScenarioDisplay(b.id);
                const selected = blueprint === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`scenario-card ${selected ? "selected" : ""}`}
                    onClick={() => handleSelectScenario(b.id)}
                  >
                    <div className="scenario-head">
                      <span className="scenario-title">{info.title}</span>
                      {info.badge && <span className="scenario-badge">{info.badge}</span>}
                    </div>
                    <div className="scenario-desc">{info.summary}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            className="advanced-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            <span>高级设置（系统镜像、CPU/内存、硬件隔离）</span>
            <svg
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              style={{
                transform: showAdvanced ? "rotate(180deg)" : "none",
                transition: "transform 160ms ease",
              }}
            >
              <path
                d="M4.2 6.2 8 10l3.8-3.8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>

          {showAdvanced && (
            <div className="advanced-panel">
              <div className="field">
                <label>系统镜像</label>
                <CabinSelect
                  value={baseImage}
                  options={baseOptions}
                  disabled={noBases}
                  onChange={setBaseImage}
                />
                <div className="field-hint">
                  通常保持自动匹配即可；仅在需要指定特定黄金快照时手动切换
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
                    onChange={(e) => setCpu(Number(e.target.value) || 2)}
                  />
                </div>
                <div className="field">
                  <label>内存 (MB)</label>
                  <input
                    className="input"
                    type="number"
                    min={2048}
                    max={12288}
                    step={512}
                    value={memoryMb}
                    onChange={(e) => setMemoryMb(Number(e.target.value) || 4096)}
                  />
                </div>
              </div>

              <div className="field">
                <label>关联项目备注（可选）</label>
                <input
                  className="input"
                  placeholder="例如 chatfly / flyagent"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                />
              </div>

              <label className="check-line">
                <input
                  type="checkbox"
                  checked={isolateAudio}
                  onChange={(e) => setIsolateAudio(e.target.checked)}
                />
                <span>后台默认隔离音频（取消会共享音频输入和输出，启动时生效）</span>
              </label>
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={isolateClipboard}
                  onChange={(e) => setIsolateClipboard(e.target.checked)}
                />
                <span>后台默认隔离剪贴板（启动时生效，与屏幕共享窗口开关独立）</span>
              </label>
            </div>
          )}

          <div className="agent-tip-bar">
            提示：接入 MCP 后，你也可以直接对 AI Agent 说「帮我建一个隔离计算舱」由 Agent 自动创建并启动，无需手动填写。
          </div>
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() =>
              onSubmit({
                name: name.trim(),
                blueprint,
                baseImage,
                cpu,
                memoryMb,
                project: project.trim(),
                isolateAudio,
                isolateClipboard,
              })
            }
          >
            {submitting ? "正在克隆…" : "创建计算舱"}
          </button>
        </div>
      </div>
    </div>
  );
}
