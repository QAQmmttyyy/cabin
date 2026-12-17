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
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal modal-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-description"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape" && !busy) onClose(); }}
      >
        <div className="modal-head">
          <div className="modal-title" id="confirm-title">{dialog.title}</div>
        </div>
        <div className="modal-body" id="confirm-description">
          <div className="confirm-description">{dialog.description}</div>
          {dialog.detail && <div className="confirm-detail">{dialog.detail}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn" autoFocus disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            className={`btn ${dialog.danger ? "btn-danger-solid" : "btn-primary"}`}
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
