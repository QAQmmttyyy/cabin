export interface ConfirmDialogState {
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

export interface ConfirmSheetProps {
  dialog: ConfirmDialogState | null;
  busy?: boolean;
  onClose: () => void;
}

export function ConfirmSheet({ dialog, busy = false, onClose }: ConfirmSheetProps) {
  if (!dialog) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{dialog.title}</h2>
          <p>{dialog.description}</p>
        </div>
        {dialog.detail && (
          <div className="modal-body">
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                background: "var(--bg-subtle)",
                border: "1px solid var(--hairline)",
                fontSize: 12.5,
                lineHeight: 1.55,
                whiteSpace: "pre-line",
                color: "var(--ink-secondary)",
              }}
            >
              {dialog.detail}
            </div>
          </div>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            className={`btn ${dialog.danger ? "btn-danger" : "btn-primary"}`}
            style={
              dialog.danger
                ? {
                    background: "#b91c1c",
                    borderColor: "#b91c1c",
                    color: "#ffffff",
                  }
                : undefined
            }
            disabled={busy}
            onClick={() => {
              dialog.onConfirm();
              onClose();
            }}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
