import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { Button } from "@/components/ui/button"
import { LoadingState } from "@/components/loading-state"
import { createClientMessageId } from "@/lib/message-id"
import {
  clampMeetingWindowPosition,
  updateMeetingWindowViewport,
} from "../../../../shared/meeting-window-drag"
import {
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  MoveDiagonal2Icon,
  XIcon,
  ExternalLinkIcon,
  PictureInPicture2Icon,
  PhoneIcon,
} from "@/components/icons"

type Position = { x: number; y: number }
type Size = { width: number; height: number }
type Gesture = {
  kind: "drag" | "resize"
  pointer: number
  target: HTMLElement
  start: Position
  origin: Position
  current: Position
  size: Size
  initialSize: Size
  moved: boolean
  animation?: number
}

function resizeWithinViewport(origin: Position, size: Size): Size {
  const width = Math.max(1, window.innerWidth - origin.x - 16)
  const height = Math.max(1, window.innerHeight - origin.y - 16)
  return {
    width: Math.max(Math.min(320, width), Math.min(size.width, width)),
    height: Math.max(Math.min(240, height), Math.min(size.height, height)),
  }
}

function withinViewport(
  { width, height }: { width: number; height: number },
  position: Position
): Position {
  return {
    x: Math.max(0, Math.min(position.x, window.innerWidth - width)),
    y: Math.max(0, Math.min(position.y, window.innerHeight - height)),
  }
}

export function MeetingFrame({
  url,
  kind,
  onClose,
  onActivity,
  onClosing,
  onHandoff,
}: {
  url: string
  kind?: "call"
  onClose: () => void
  onActivity?: (active: boolean) => void
  onClosing?: (closing: boolean) => void
  onHandoff?: (pending: boolean) => void
}) {
  const isCall = kind === "call" || new URL(url).pathname === "/calls/new"
  const label = isCall ? "通话" : "会议"
  const frame = useRef<HTMLIFrameElement>(null)
  const panel = useRef<HTMLElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [position, setPosition] = useState<Position | null>(null)
  const [manualSize, setManualSize] = useState<Size | null>(null)
  const [interaction, setInteraction] = useState<Gesture["kind"] | null>(null)
  const [minimized, setMinimized] = useState(false)
  const [floating, setFloating] = useState(false)
  const [loading, setLoading] = useState(true)
  useEffect(() => setLoading(true), [url])
  const [controls, setControls] = useState(false)
  const smallStart = useRef<Position | null>(null)
  const smallMoved = useRef(false)
  const controlsPanel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setControls(false)
  }, [floating])
  useEffect(() => {
    if (!floating || !controls) return
    const timer = setTimeout(() => {
      if (!controlsPanel.current?.contains(document.activeElement))
        setControls(false)
    }, 3000)
    return () => clearTimeout(timer)
  }, [floating, controls])
  const [videoRoom, setVideoRoom] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const transfer = useRef<{
    id: string
    tab: Window
    url: string
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const [transferring, setTransferring] = useState(false)
  const [released, setReleased] = useState(false)
  const [meetingID, setMeetingID] = useState<string>()
  const [dockPosition, setDockPosition] = useState<Position | null>(null)
  const [visibleDockPosition, setVisibleDockPosition] =
    useState<Position | null>(null)
  const [inRoom, setInRoom] = useState(false)
  const [closing, setClosing] = useState(false)
  const cleanupPending = useRef(false)
  // A timeout restores visibility, but only acknowledgement or explicit
  // force-close may release the provider's replacement guard.
  const beginClosing = () => {
    cleanupPending.current = true
    setClosing(true)
    onClosing?.(true)
  }
  const [error, setError] = useState("")
  const origin = new URL(url).origin
  const movable = minimized || floating || !expanded
  const docking = useRef(false)
  useLayoutEffect(() => {
    const element = panel.current
    if (!movable || !element) return
    const clamp = () => {
      if (cleanupPending.current) return
      if (minimized || floating) updateMeetingWindowViewport(element)
      const size = element.getBoundingClientRect()
      if (gesture.current) {
        if (gesture.current.kind === "drag") gesture.current.size = size
        return
      }
      if (minimized || floating) {
        const preferred = dockPosition ?? { x: size.left, y: size.top }
        if (!dockPosition) setDockPosition(preferred)
        const next = clampMeetingWindowPosition(size, preferred)
        setVisibleDockPosition((current) =>
          current?.x === next.x && current?.y === next.y ? current : next
        )
        return
      }
      setPosition((current) => {
        if (!current) return null
        const next = withinViewport(size, current)
        return next.x === current.x && next.y === current.y ? current : next
      })
    }
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(clamp)
    resize?.observe(element)
    window.addEventListener("resize", clamp)
    const viewport = window.visualViewport
    viewport?.addEventListener("resize", clamp)
    viewport?.addEventListener("scroll", clamp)
    if (minimized || floating) clamp()
    return () => {
      resize?.disconnect()
      window.removeEventListener("resize", clamp)
      viewport?.removeEventListener("resize", clamp)
      viewport?.removeEventListener("scroll", clamp)
      element.style.removeProperty("--meeting-viewport-width")
      element.style.removeProperty("--meeting-viewport-height")
    }
  }, [movable, minimized, floating, dockPosition])
  const finishGesture = () => {
    const current = gesture.current
    if (!current) return
    gesture.current = null
    if (current.animation !== undefined) cancelAnimationFrame(current.animation)
    if (docking.current) {
      if (current.moved)
        setDockPosition(
          clampMeetingWindowPosition(current.size, current.current)
        )
    } else setPosition(withinViewport(current.size, current.current))
    if (current.kind === "resize") {
      if (movable && panel.current) {
        panel.current.style.width = `${current.size.width}px`
        panel.current.style.height = `${current.size.height}px`
      }
      setManualSize(current.size)
    }
    setInteraction(null)
    if (current.target.hasPointerCapture?.(current.pointer))
      current.target.releasePointerCapture(current.pointer)
  }
  useLayoutEffect(() => {
    // Switching window modes can remove the handle before lostpointercapture.
    finishGesture()
  }, [expanded, minimized, floating])
  useLayoutEffect(() => {
    if (!interaction) panel.current?.style.removeProperty("transform")
  }, [interaction])
  useEffect(
    () => () => {
      const current = gesture.current
      if (current?.animation !== undefined)
        cancelAnimationFrame(current.animation)
      gesture.current = null
    },
    []
  )
  const startGesture = (
    event: ReactPointerEvent<HTMLElement>,
    kind: Gesture["kind"]
  ) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !movable ||
      gesture.current ||
      !panel.current
    )
      return
    const bounds = panel.current.getBoundingClientRect()
    const origin = { x: bounds.left, y: bounds.top }
    const size = { width: bounds.width, height: bounds.height }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    // Replace CSS centering before a room-status change can change its origin.
    docking.current = minimized || floating
    if (!minimized && !floating) setPosition(origin)
    if (kind === "resize") setManualSize(size)
    gesture.current = {
      kind,
      pointer: event.pointerId,
      target: event.currentTarget,
      start: { x: event.clientX, y: event.clientY },
      origin,
      current: origin,
      size,
      initialSize: size,
      moved: false,
    }
    setInteraction(kind)
  }
  const moveGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (current?.pointer !== event.pointerId || !panel.current) return
    const x = event.clientX - current.start.x
    const y = event.clientY - current.start.y
    if (x || y) current.moved = true
    if (current.kind === "drag") {
      const clamp = docking.current
        ? clampMeetingWindowPosition
        : withinViewport
      current.current = clamp(current.size, {
        x: current.origin.x + x,
        y: current.origin.y + y,
      })
    } else {
      current.size = resizeWithinViewport(current.origin, {
        width: current.initialSize.width + x,
        height: current.initialSize.height + y,
      })
    }
    if (current.animation !== undefined) return
    current.animation = requestAnimationFrame(() => {
      current.animation = undefined
      if (gesture.current !== current || !panel.current) return
      if (current.kind === "drag") {
        const x = current.current.x - current.origin.x
        const y = current.current.y - current.origin.y
        panel.current.style.transform = `translate3d(${x}px, ${y}px, 0)`
      } else {
        panel.current.style.width = `${current.size.width}px`
        panel.current.style.height = `${current.size.height}px`
      }
    })
  }
  const endGesture = (event: ReactPointerEvent<HTMLElement>) => {
    if (gesture.current?.pointer === event.pointerId) finishGesture()
  }
  const smallDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !event.isPrimary) return
    smallStart.current = { x: event.clientX, y: event.clientY }
    smallMoved.current = false
    startGesture(event, "drag")
  }
  const smallMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = smallStart.current
    if (!start) return
    if (
      !smallMoved.current &&
      Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6
    )
      return
    smallMoved.current = true
    setControls(false)
    moveGesture(event)
  }
  const smallEnd = (event: ReactPointerEvent<HTMLElement>) => {
    const tap =
      smallStart.current && !smallMoved.current && event.type === "pointerup"
    smallStart.current = null
    endGesture(event)
    if (tap) setControls((shown) => !shown)
  }
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.origin !== origin ||
        event.source !== frame.current?.contentWindow
      )
        return
      if (event.data?.kind === "magicmeet:presentation-ready")
        frame.current?.contentWindow?.postMessage(
          { kind: "magicmeet:presentation", mode: floating ? "mini" : "full" },
          origin
        )
      if (
        event.data?.kind === "magicmeet:presentation-request" &&
        !cleanupPending.current
      ) {
        if (
          event.data.mode === "full" ||
          (event.data.mode === "mini" && videoRoom)
        ) {
          setMinimized(false)
          setFloating(event.data.mode === "mini")
        }
      }
      const pending = transfer.current
      if (
        pending &&
        event.data?.id === pending.id &&
        ["magicmeet:handoff-ready", "magicmeet:handoff-failed"].includes(
          event.data?.kind
        )
      ) {
        clearTimeout(pending.timer)
        transfer.current = null
        setTransferring(false)
        if (event.data.kind === "magicmeet:handoff-ready") {
          setReleased(true)
          onActivity?.(false)
        }
        if (
          event.data.kind === "magicmeet:handoff-ready" &&
          !pending.tab.closed
        ) {
          try {
            pending.tab.location.replace(pending.url)
            onClose()
          } catch {
            setError("无法打开新标签页，请重试。")
          }
        } else {
          if (!pending.tab.closed) pending.tab.close()
          setError(
            event.data.kind === "magicmeet:handoff-ready"
              ? "交接已完成，目标标签页已关闭，请再次打开会议。"
              : "会议未能转移到新标签页，请重试。"
          )
        }
        onHandoff?.(false)
        return
      }
      if (event.data?.kind === "magicmeet:closed") onClose()
      if (event.data?.kind === "magicmeet:closing") {
        setError("")
        beginClosing()
      }
      if (
        event.data?.kind === "magicmeet:status" &&
        typeof event.data.active === "boolean"
      ) {
        if (cleanupPending.current) return
        if (
          typeof event.data.meeting_id === "string" &&
          /^[a-f0-9-]{36}$/i.test(event.data.meeting_id)
        )
          setMeetingID(event.data.meeting_id)
        if (
          event.data.active &&
          ["audio", "video"].includes(event.data.media_mode)
        )
          setInRoom(true)
        else if (!event.data.active) setInRoom(false)
        setVideoRoom(event.data.active && event.data.media_mode === "video")
        if (!event.data.active) setFloating(false)
        onActivity?.(event.data.active)
      }
      if (event.data?.kind === "magicmeet:close-failed") {
        setClosing(false)
        setError("未能离开会议，请在会议页面重试。")
      }
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [origin, onClose, onActivity, onClosing, onHandoff, floating, videoRoom])
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { kind: "magicmeet:presentation", mode: floating ? "mini" : "full" },
      origin
    )
  }, [floating, origin])
  useEffect(() => {
    if (!closing) return
    const timer = setTimeout(() => {
      setClosing(false)
      setError("会议页面未响应。可在页面内离会，或确认后关闭。")
    }, 10000)
    return () => clearTimeout(timer)
  }, [closing])
  useEffect(
    () => () => {
      if (transfer.current) {
        clearTimeout(transfer.current.timer)
        if (!transfer.current.tab.closed) transfer.current.tab.close()
        transfer.current = null
      }
    },
    []
  )
  const source = new URL(url)
  if (location.protocol === "https:" && source.protocol === "http:")
    return (
      <section
        aria-label={`${label}页面`}
        className="fixed inset-4 z-50 flex flex-col items-center justify-center gap-4 rounded-lg border bg-background p-6 shadow-xl"
      >
        <p role="status">
          当前会议服务使用 HTTP，无法嵌入 HTTPS 页面。请在独立窗口打开，或配置
          HTTPS 会议地址。
        </p>
        <a href={url} target="_blank" rel="noopener noreferrer">
          独立窗口打开
        </a>
        <Button size="sm" onClick={onClose}>
          关闭会议页
        </Button>
      </section>
    )
  source.searchParams.set("embed_origin", location.origin)
  const positioned =
    movable &&
    (minimized || floating ? (visibleDockPosition ?? dockPosition) : position)
  const external = new URL(url)
  external.searchParams.delete("embed_origin")
  external.searchParams.delete("compact")
  if (meetingID) {
    external.pathname = "/meetings/" + meetingID
    external.search = ""
    external.hash = ""
    if (released) external.hash = "handoff=1"
  }
  return (
    <section
      ref={panel}
      aria-label={`${label}页面`}
      style={{
        display: closing && !error ? "none" : undefined,
        ...(positioned
          ? {
              left: positioned.x,
              top: positioned.y,
              right: "auto",
              bottom: "auto",
              translate: "none",
            }
          : {}),
        ...(!minimized && !floating && movable && manualSize
          ? {
              width: manualSize.width,
              height: manualSize.height,
              maxWidth: "calc(100vw - 2rem)",
              maxHeight: "calc(100dvh - 2rem)",
            }
          : {}),
      }}
      className={
        floating
          ? "fixed right-4 bottom-[min(80px,25dvh)] z-50 flex aspect-video w-[max(1px,min(360px,calc(var(--meeting-viewport-width,100vw)-16px),calc((var(--meeting-viewport-height,100dvh)-16px)*16/9)))] flex-col overflow-hidden rounded-xl bg-black shadow-lg"
          : minimized
            ? "fixed top-20 left-2 z-50 max-w-[calc(100vw-1rem)] rounded-full border bg-background p-1 shadow-md"
            : expanded
              ? "fixed inset-4 z-50 flex flex-col rounded-lg border bg-background shadow-xl"
              : inRoom
                ? "fixed top-1/2 left-1/2 z-50 flex h-[min(640px,calc(100dvh-2rem))] w-[min(960px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background shadow-xl"
                : source.searchParams.get("media_mode") === "audio"
                  ? "fixed top-1/2 left-1/2 z-50 flex h-[min(360px,calc(100dvh-2rem))] w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background shadow-xl"
                  : "fixed top-1/2 left-1/2 z-50 flex h-[min(440px,calc(100dvh-2rem))] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background shadow-xl"
      }
    >
      <div
        hidden={floating}
        className={
          floating
            ? "hidden"
            : minimized
              ? "flex items-center gap-2 px-2 py-1"
              : "flex items-center gap-1 border-b px-2 py-1"
        }
      >
        {movable && (
          <div
            className={`flex-1 touch-none py-1 pl-2 text-sm font-medium select-none ${interaction === "drag" ? "cursor-grabbing" : "cursor-grab"}`}
            title={floating ? undefined : "拖动会议窗口"}
            onPointerDown={(event) => startGesture(event, "drag")}
            onPointerMove={moveGesture}
            onPointerUp={endGesture}
            onPointerCancel={endGesture}
            onLostPointerCapture={endGesture}
          >
            {minimized ? (
              <span className="flex items-center gap-2">
                <PhoneIcon className="size-4 text-emerald-500" />
                通话中
              </span>
            ) : (
              label
            )}
          </div>
        )}
        {!floating && !minimized && (
          <a
            href={external.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`在新标签页打开${label}`}
            title={
              transferring ? `正在转移${label}…` : `在新标签页打开${label}`
            }
            aria-busy={transferring || undefined}
            onClick={(event) => {
              if (transfer.current) {
                event.preventDefault()
                if (!transfer.current.tab.closed) transfer.current.tab.focus?.()
                return
              }
              if (!inRoom || !meetingID || released) return
              event.preventDefault()
              const id = createClientMessageId()
              const tab = window.open("about:blank", "_blank")
              if (!tab) {
                setError("浏览器拦截了新标签页，请允许弹出窗口后重试。")
                return
              }
              tab.opener = null
              setError("")
              setTransferring(true)
              const timer = setTimeout(() => {
                if (transfer.current?.id !== id) return
                // The iframe is still stopping media. Keep the request and its
                // destination alive so a matching late acknowledgement can finish.
                setError("会议交接耗时较长，仍在等待原窗口确认，请稍候。")
              }, 15000)
              const takeover = new URL(external.href)
              takeover.hash = "handoff=1"
              transfer.current = { id, tab, url: takeover.href, timer }
              onHandoff?.(true)
              frame.current?.contentWindow?.postMessage(
                { kind: "magicmeet:handoff", id },
                origin
              )
            }}
            className="inline-flex size-8 items-center justify-center rounded-md hover:bg-accent"
          >
            <ExternalLinkIcon className="size-4" aria-hidden="true" />
          </a>
        )}
        {(videoRoom || floating) && (
          <Button
            size="sm"
            variant="outline"
            aria-label={floating ? "返回完整会议" : "小窗播放"}
            onClick={() => {
              setMinimized(false)
              setFloating(!floating)
            }}
          >
            {floating ? (
              "返回会议"
            ) : (
              <PictureInPicture2Icon className="size-4" />
            )}
          </Button>
        )}
        {!floating && (
          <Button
            className={expanded && !minimized ? "ml-auto" : undefined}
            size="sm"
            variant="outline"
            aria-label={minimized ? `返回${label}` : "最小化"}
            onClick={() => setMinimized(!minimized)}
          >
            {minimized ? (
              <Maximize2Icon className="size-4" />
            ) : (
              <MinusIcon className="size-4" />
            )}
          </Button>
        )}
        {!minimized && !floating && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={expanded ? "还原窗口" : "放大窗口"}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              <Minimize2Icon className="size-4" />
            ) : (
              <Maximize2Icon className="size-4" />
            )}
          </Button>
        )}
        {!minimized && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={closing ? "正在离开…" : `关闭${label}页`}
            disabled={closing}
            onClick={() => {
              if (
                !window.confirm(
                  `确定${isCall ? "挂断通话" : "离开会议"}并关闭窗口？`
                )
              )
                return
              beginClosing()
              setError("")
              frame.current?.contentWindow?.postMessage(
                { kind: "magicmeet:close" },
                origin
              )
            }}
          >
            {closing ? "正在离开…" : <XIcon className="size-4" />}
          </Button>
        )}
      </div>
      {error && !floating && (
        <div role="alert" className="p-2">
          {error}
          <Button
            variant="outline"
            onClick={() => {
              if (window.confirm("关闭页面将中断当前会议连接。继续？"))
                onClose()
            }}
          >
            强制关闭
          </Button>
        </div>
      )}
      <div
        className={
          minimized
            ? "relative h-0 flex-none"
            : "relative flex min-h-0 flex-1 flex-col"
        }
      >
        <iframe
          ref={frame}
          title={`MagicMeet ${label}`}
          src={source.href}
          onLoad={() => setLoading(false)}
          className={[
            "min-h-0 w-full flex-1 border-0",
            interaction ? "pointer-events-none" : "",
          ].join(" ")}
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
                  }
                : undefined
          }
          allow="camera; microphone; speaker-selection; display-capture; fullscreen; clipboard-write"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          referrerPolicy="no-referrer"
        />
        {loading && !floating && !minimized && (
          <LoadingState
            meeting
            label={`正在加载${label}…`}
            className="absolute inset-0 bg-background"
          />
        )}
      </div>
      {floating && (
        <>
          <div
            role="button"
            tabIndex={0}
            aria-label="显示视频小窗控制"
            aria-expanded={controls}
            title="拖动会议窗口"
            className={`absolute inset-0 z-10 touch-none select-none ${interaction === "drag" ? "cursor-grabbing" : "cursor-grab"}`}
            onPointerDown={smallDown}
            onPointerMove={smallMove}
            onPointerUp={smallEnd}
            onPointerCancel={smallEnd}
            onLostPointerCapture={smallEnd}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                setControls((shown) => !shown)
              }
              if (event.key === "Escape") setControls(false)
            }}
          />
          {controls && (
            <div
              ref={controlsPanel}
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/15"
            >
              <Button
                size="icon"
                variant="ghost"
                aria-label="返回完整会议"
                title="返回会议"
                className="pointer-events-auto size-12 rounded-full bg-black/65 text-white hover:bg-black/80 hover:text-white"
                onClick={() => setFloating(false)}
              >
                <Maximize2Icon className="size-5" />
              </Button>
            </div>
          )}
        </>
      )}
      {movable && !minimized && !floating && (
        <button
          type="button"
          aria-label="调整会议窗口大小"
          title="拖动调整大小，方向键微调"
          className="absolute right-0 bottom-0 z-10 flex size-5 cursor-se-resize touch-none items-center justify-center rounded-tl border-t border-l bg-background text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          onPointerDown={(event) => startGesture(event, "resize")}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
          onLostPointerCapture={endGesture}
          onKeyDown={(event) => {
            if (
              gesture.current ||
              !panel.current ||
              !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                event.key
              )
            )
              return
            event.preventDefault()
            const bounds = panel.current.getBoundingClientRect()
            const origin = { x: bounds.left, y: bounds.top }
            const step = event.shiftKey ? 40 : 10
            setPosition(origin)
            setManualSize(
              resizeWithinViewport(origin, {
                width:
                  bounds.width +
                  (event.key === "ArrowRight"
                    ? step
                    : event.key === "ArrowLeft"
                      ? -step
                      : 0),
                height:
                  bounds.height +
                  (event.key === "ArrowDown"
                    ? step
                    : event.key === "ArrowUp"
                      ? -step
                      : 0),
              })
            )
          }}
        >
          <MoveDiagonal2Icon className="size-3" aria-hidden="true" />
        </button>
      )}
    </section>
  )
}
