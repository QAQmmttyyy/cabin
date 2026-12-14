import { useEffect, useRef, useState } from "react";
import RFB from "@novnc/novnc";
import type { EmbeddedVncSession } from "./types";

interface Props {
  session: EmbeddedVncSession;
  className?: string;
  onStatusChange?: (status: "connecting" | "connected" | "disconnected", detail?: string) => void;
  onDoubleClick?: () => void;
}

/**
 * 视口内只读实时桌面监控组件。
 * 与静态预览 <img> 共用同一绝对定位盒，并通过 ResizeObserver 同步重算缩放，
 * 确保实时画面与非实时静态预览的宽高比和居中位置严格一致。
 */
export function LiveDesktop({
  session,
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
    rfb.viewOnly = true;
    rfb.scaleViewport = true;
    rfb.clipViewport = false;
    rfb.resizeSession = false;
    rfb.background = "#000000";
    rfb.focusOnClick = false;
    rfbRef.current = rfb;

    // 强制 noVNC 重新按当前容器物理像素盒计算等比缩放，消除 WKWebView 首帧比例偏移
    const syncScale = () => {
      const active = rfbRef.current;
      if (!active) return;
      active.scaleViewport = false;
      active.scaleViewport = true;
    };

    const ro = new ResizeObserver(() => {
      window.requestAnimationFrame(syncScale);
    });
    ro.observe(container);

    let rescaleTimers: number[] = [];

    const handleConnect = () => {
      setStatus("connected");
      setDetail("");
      onStatusChange?.("connected");
      // 首帧 framebuffer 尺寸通常在 connect 后 50~300ms 到达，补触发两次重算确保 100% 对齐
      syncScale();
      rescaleTimers.push(window.setTimeout(syncScale, 120));
      rescaleTimers.push(window.setTimeout(syncScale, 360));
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

    const handleDesktopName = () => {
      window.requestAnimationFrame(syncScale);
    };

    rfb.addEventListener("connect", handleConnect);
    rfb.addEventListener("disconnect", handleDisconnect);
    rfb.addEventListener("credentialsrequired", handleCreds);
    rfb.addEventListener("securityfailure", handleSecFail);
    rfb.addEventListener("desktopname", handleDesktopName);

    return () => {
      ro.disconnect();
      for (const t of rescaleTimers) {
        window.clearTimeout(t);
      }
      rescaleTimers = [];
      rfb.removeEventListener("connect", handleConnect);
      rfb.removeEventListener("disconnect", handleDisconnect);
      rfb.removeEventListener("credentialsrequired", handleCreds);
      rfb.removeEventListener("securityfailure", handleSecFail);
      rfb.removeEventListener("desktopname", handleDesktopName);
      try {
        rfb.disconnect();
      } catch {
        // 忽略清理期间已断开错误
      }
      rfbRef.current = null;
      container.innerHTML = "";
    };
    // 仅在会话凭据或 URL 变化时重连
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.ws_url, session.username, session.password]);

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
