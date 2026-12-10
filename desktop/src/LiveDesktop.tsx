import { useEffect, useRef, useState } from "react";
import RFB from "@novnc/novnc";
import type { EmbeddedVncSession } from "./types";

interface Props {
  session: EmbeddedVncSession;
  viewOnly: boolean;
  className?: string;
  onStatusChange?: (status: "connecting" | "connected" | "disconnected", detail?: string) => void;
  onDoubleClick?: () => void;
}

export function LiveDesktop({
  session,
  viewOnly,
  className,
  onStatusChange,
  onDoubleClick,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [detail, setDetail] = useState<string>("正在建立实时桌面连接…");

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    setStatus("connecting");
    setDetail("正在建立实时桌面连接…");
    onStatusChange?.("connecting");

    const rfb = new RFB(container, session.ws_url, {
      shared: true,
      credentials: {
        username: session.username,
        password: session.password,
      },
    });
    rfb.viewOnly = viewOnly;
    rfb.scaleViewport = true;
    rfb.clipViewport = false;
    rfb.resizeSession = false;
    rfb.background = "#000000";
    rfb.focusOnClick = !viewOnly;
    rfbRef.current = rfb;

    const handleConnect = () => {
      setStatus("connected");
      setDetail("");
      onStatusChange?.("connected");
      if (!rfb.viewOnly) {
        rfb.focus();
      }
    };

    const handleDisconnect = (ev: Event) => {
      const clean = (ev as CustomEvent<{ clean?: boolean }>).detail?.clean;
      const msg = clean ? "画面连接已断开" : "与舱内 VNC 连接中断，请重试";
      setStatus("disconnected");
      setDetail(msg);
      onStatusChange?.("disconnected", msg);
    };

    const handleCreds = () => {
      rfb.sendCredentials({
        username: session.username,
        password: session.password,
      });
    };

    const handleSecFail = (ev: Event) => {
      const reason = (ev as CustomEvent<{ reason?: string }>).detail?.reason || "认证失败";
      setStatus("disconnected");
      setDetail(`桌面认证失败：${reason}`);
      onStatusChange?.("disconnected", reason);
    };

    rfb.addEventListener("connect", handleConnect);
    rfb.addEventListener("disconnect", handleDisconnect);
    rfb.addEventListener("credentialsrequired", handleCreds);
    rfb.addEventListener("securityfailure", handleSecFail);

    return () => {
      rfb.removeEventListener("connect", handleConnect);
      rfb.removeEventListener("disconnect", handleDisconnect);
      rfb.removeEventListener("credentialsrequired", handleCreds);
      rfb.removeEventListener("securityfailure", handleSecFail);
      try {
        rfb.disconnect();
      } catch {
        // 忽略清理期间已断开错误
      }
      rfbRef.current = null;
      container.innerHTML = "";
    };
    // 仅在会话 URL 变化时重连；viewOnly 切换由下方独立 effect 无缝更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.ws_url, session.username, session.password]);

  useEffect(() => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    rfb.viewOnly = viewOnly;
    rfb.focusOnClick = !viewOnly;
    if (!viewOnly && status === "connected") {
      rfb.focus();
    } else if (viewOnly) {
      rfb.blur();
    }
  }, [viewOnly, status]);

  return (
    <div
      className={`live-desktop-wrap ${className ?? ""}`}
      onDoubleClick={onDoubleClick}
    >
      <div ref={hostRef} className="live-desktop-canvas" />
      {status !== "connected" && (
        <div className="live-desktop-status">
          <span>{detail}</span>
        </div>
      )}
    </div>
  );
}
