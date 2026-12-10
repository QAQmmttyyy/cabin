import type { ReactNode } from "react";
import { IconExternal } from "../Icons";
import { LiveDesktop } from "../LiveDesktop";
import type { EmbeddedVncSession } from "../types";

export interface TakeoverOverlayProps {
  cabin: string;
  session: EmbeddedVncSession;
  viewOnly: boolean;
  /** Storybook 可传入静态预览节点代替真实 WebSocket VNC */
  previewSlot?: ReactNode;
  onToggleViewOnly: () => void;
  onOpenSystemScreenSharing: () => void;
  onClose: () => void;
}

export function TakeoverOverlay({
  cabin,
  session,
  viewOnly,
  previewSlot,
  onToggleViewOnly,
  onOpenSystemScreenSharing,
  onClose,
}: TakeoverOverlayProps) {
  return (
    <div className="takeover-shell">
      <div className="takeover-bar">
        <div className="takeover-info">
          <span className="dot ok" />
          <strong>{cabin}</strong>
          <span className="mono" style={{ opacity: 0.6 }}>
            {session.ip}
          </span>
          <span style={{ opacity: 0.65 }}>
            {viewOnly ? "仅观看" : "键鼠已接管"}
          </span>
        </div>
        <div className="takeover-actions">
          <button
            className={`takeover-btn ${!viewOnly ? "active" : ""}`}
            onClick={onToggleViewOnly}
          >
            {viewOnly ? "切为键鼠接管" : "切为仅观看"}
          </button>
          <button className="takeover-btn" onClick={onOpenSystemScreenSharing}>
            <IconExternal size={13} /> 系统屏幕共享
          </button>
          <button className="takeover-btn" onClick={onClose}>
            退出接管
          </button>
        </div>
      </div>
      <div className="takeover-stage">
        {previewSlot ?? <LiveDesktop session={session} viewOnly={viewOnly} />}
      </div>
    </div>
  );
}
