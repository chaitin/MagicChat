import PictureInPictureOnIcon from "@hugeicons/core-free-icons/dist/esm/PictureInPictureOnIcon";
import { bindMeetingWindowDrag } from "../../../../shared/meeting-window-drag";
import { useEffect, useRef, useState } from "react";
import { useXGUITheme, XGUIButton } from "@/xgui";
import { CompactIconButton } from "@/components/buttons/compact-icon-button";
import { MeetingLoadingState } from "@/components/feedback/meeting-loading-state";
import { PictureInPicture2 } from "@/components/icons/integration-icons";
const Button = XGUIButton;

export function MeetingWebFrame({
  url,
  onClose,
  onActivity,
  onClosing,
}: {
  url: string;
  onClose: () => void;
  onActivity?: (active: boolean) => void;
  onClosing?: (closing: boolean) => void;
}) {
  const { colors } = useXGUITheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const [minimized, setMinimized] = useState(false);
  const [floating, setFloating] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => setLoading(true), [url]);
  const [controls, setControls] = useState(false);
  useEffect(() => {
    setControls(false);
  }, [floating]);
  useEffect(() => {
    if (!floating || !controls) return;
    const timer = setTimeout(() => setControls(false), 3000);
    return () => clearTimeout(timer);
  }, [floating, controls]);
  const [videoRoom, setVideoRoom] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((floating || minimized) && panel.current && handle.current)
      return bindMeetingWindowDrag(
        panel.current,
        handle.current,
        () => {
          if (minimized) setMinimized(false);
          else setControls((shown) => !shown);
        },
        () => setControls(false),
      );
  }, [floating, minimized]);
  const [closing, setClosing] = useState(false);
  // Retry visibility must not allow a new launch to discard pending cleanup.
  const cleanupPending = useRef(false);
  const beginClosing = () => {
    cleanupPending.current = true;
    setClosing(true);
    setError("");
    onClosing?.(true);
  };
  const [error, setError] = useState("");
  const origin = new URL(url).origin;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.origin !== origin ||
        event.source !== frame.current?.contentWindow
      )
        return;
      if (event.data?.kind === "magicmeet:presentation-ready")
        frame.current?.contentWindow?.postMessage(
          { kind: "magicmeet:presentation", mode: floating ? "mini" : "full" },
          origin,
        );
      if (
        event.data?.kind === "magicmeet:presentation-request" &&
        !cleanupPending.current &&
        (event.data.mode === "full" ||
          (event.data.mode === "mini" && videoRoom))
      ) {
        setMinimized(false);
        setFloating(event.data.mode === "mini");
      }
      if (event.data?.kind === "magicmeet:closed") onClose();
      if (event.data?.kind === "magicmeet:closing") beginClosing();
      if (
        event.data?.kind === "magicmeet:status" &&
        typeof event.data.active === "boolean"
      )
        if (!cleanupPending.current) {
          setVideoRoom(event.data.active && event.data.media_mode === "video");
          if (!event.data.active) setFloating(false);
          onActivity?.(event.data.active);
        }
      if (event.data?.kind === "magicmeet:close-failed") {
        setClosing(false);
        setError("未能离开会议，请在会议页面重试。");
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin, onClose, onActivity, onClosing, floating, videoRoom]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { kind: "magicmeet:presentation", mode: floating ? "mini" : "full" },
      origin,
    );
  }, [floating, origin]);
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => {
      setClosing(false);
      setError("会议页面未响应。可在页面内离会，或确认后关闭。");
    }, 10000);
    return () => clearTimeout(timer);
  }, [closing]);
  const source = new URL(url);
  if (location.protocol === "https:" && source.protocol === "http:")
    return (
      <section
        aria-label="会议页面"
        style={{
          position: "fixed",
          inset: 12,
          zIndex: 10000,
          background: colors.background0,
          color: colors.textPrimary,
          padding: 24,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
        }}
      >
        <p role="status">
          当前会议服务使用 HTTP，无法嵌入 HTTPS 页面。请在独立窗口打开，或配置
          HTTPS 会议地址。
        </p>
        <a href={url} target="_blank" rel="noopener noreferrer">
          独立窗口打开
        </a>
        <Button size="mini" onPress={onClose}>
          关闭会议页
        </Button>
      </section>
    );
  source.searchParams.set("embed_origin", location.origin);
  return (
    <section
      ref={panel}
      aria-label="会议页面"
      style={{
        position: "fixed",
        zIndex: 10000,
        background: colors.background0,
        color: colors.textPrimary,
        display: closing && !error ? "none" : "flex",
        flexDirection: "column",
        ...(floating
          ? {
              bottom: "min(80px, 25dvh)",
              right: 16,
              width:
                "max(1px, min(360px, calc(var(--meeting-viewport-width, 100vw) - 16px), calc((var(--meeting-viewport-height, 100dvh) - 16px) * 16 / 9)))",
              aspectRatio: "16 / 9",
            }
          : minimized
            ? { bottom: 80, right: 16 }
            : { inset: 12 }),
        border: floating ? 0 : `1px solid ${colors.foreground3}`,
        borderRadius: floating ? 12 : minimized ? 24 : 8,
        overflow: floating ? "hidden" : undefined,
        boxShadow:
          floating || minimized ? "0 4px 16px rgba(0,0,0,.18)" : undefined,
      }}
    >
      <div
        style={{
          display: floating || minimized ? "none" : "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 8,
          padding: 8,
        }}
      >
        {videoRoom && !floating && (
          <CompactIconButton
            icon={PictureInPictureOnIcon}
            accessibilityLabel="小窗播放"
            onPress={() => {
              setMinimized(false);
              setFloating(true);
            }}
          />
        )}
        {!floating && (
          <Button
            size="mini"
            variant="secondary"
            onPress={() => setMinimized(!minimized)}
          >
            {minimized ? "返回会议" : "最小化"}
          </Button>
        )}
        {!floating && (
          <a href={url} target="_blank" rel="noopener noreferrer">
            独立窗口打开
          </a>
        )}
        <Button
          size="mini"
          disabled={closing}
          onPress={() => {
            if (!window.confirm("确定离开会议并关闭窗口？")) return;
            beginClosing();
            frame.current?.contentWindow?.postMessage(
              { kind: "magicmeet:close" },
              origin,
            );
          }}
        >
          {closing ? "正在离开…" : "关闭会议页"}
        </Button>
      </div>
      {error && !floating && (
        <div role="alert" style={{ padding: 8 }}>
          {error}
          <Button
            variant="secondary"
            onPress={() => {
              if (window.confirm("关闭页面将中断当前会议连接。继续？"))
                onClose();
            }}
          >
            强制关闭
          </Button>
        </div>
      )}
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          flex: minimized ? 0 : 1,
          minHeight: 0,
        }}
      >
        <iframe
          ref={frame}
          title="MagicMeet 会议"
          src={source.href}
          onLoad={() => setLoading(false)}
          style={
            minimized
              ? {
                  height: 0,
                  width: 0,
                  position: "absolute",
                  visibility: "hidden",
                }
              : floating
                ? {
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    border: 0,
                  }
                : { flex: 1, width: "100%", border: 0 }
          }
          allow="camera; microphone; display-capture; fullscreen; clipboard-write"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          referrerPolicy="no-referrer"
        />
        {loading && !minimized && !floating && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              backgroundColor: colors.background0,
            }}
          >
            <MeetingLoadingState />
          </div>
        )}
      </div>
      {(floating || minimized) && (
        <div
          ref={handle}
          role="button"
          tabIndex={0}
          aria-label={minimized ? "返回会议" : "显示视频小窗控制"}
          aria-expanded={floating ? controls : undefined}
          title={
            minimized ? "轻触返回，拖动可移动" : "轻触显示控制，拖动可移动"
          }
          style={
            floating
              ? {
                  position: "absolute",
                  inset: 0,
                  zIndex: 1,
                  cursor: "grab",
                  touchAction: "none",
                }
              : {
                  width: 176,
                  height: 48,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 10,
                  cursor: "grab",
                  touchAction: "none",
                }
          }
        >
          {minimized && (
            <>
              <span style={{ color: "#16a36a" }} aria-hidden="true">
                ●
              </span>
              <span>返回会议</span>
            </>
          )}
        </div>
      )}
      {floating && controls && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 2,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,.15)",
            pointerEvents: "none",
          }}
        >
          <button
            type="button"
            aria-label="返回完整会议"
            title="返回会议"
            onClick={() => setFloating(false)}
            style={{
              pointerEvents: "auto",
              width: 48,
              height: 48,
              border: 0,
              borderRadius: "50%",
              background: "rgba(20,20,20,.68)",
              color: "white",
              display: "grid",
              placeItems: "center",
              cursor: "pointer",
            }}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5" />
            </svg>
          </button>
        </div>
      )}
    </section>
  );
}
