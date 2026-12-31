import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { ReadScope } from "../../../shared/sdk-chat"
import type {
  MediaItem,
  MediaLease,
  MediaOpen,
  MediaProgress,
  SdkMediaBridge,
} from "../../../shared/sdk-media"

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + " B"
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB"
  return (bytes / 1024 ** 2).toFixed(1) + " MiB"
}
export function mediaRequest(scope: ReadScope, key: string): MediaOpen {
  return { targetId: scope.targetId, viewId: scope.viewId, key, requestId: crypto.randomUUID() }
}
function release(api: SdkMediaBridge, item: MediaOpen) {
  void api.release(item).catch(() => {})
}

export function RoomAvatar({
  scope,
  asset,
  fallback,
}: {
  scope: ReadScope
  asset: string
  fallback: ReactNode
}) {
  const node = useRef<HTMLSpanElement>(null)
  // 加载中留空，失败才渲染类型图标；透明图片下不叠占位层。
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const api = window.desktop?.sdkMedia
    if (!node.current || !api) return
    let live = true
    let active: MediaOpen | undefined
    const stop = () => {
      if (active) release(api, active)
      active = undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!live) return
      if (!entry.isIntersecting) {
        stop()
        setUrl(null)
        return
      }
      if (active) return
      const item = (active = mediaRequest(scope, asset))
      void api
        .acquire(item)
        .then((result) => {
          if (active !== item) {
            if (result.ok) release(api, item)
            return
          }
          setUrl(result.ok ? result.data.url : "")
        })
        .catch(() => {
          if (active === item) setUrl("")
        })
    })
    observer.observe(node.current)
    return () => {
      live = false
      observer.disconnect()
      stop()
    }
  }, [scope, asset])
  return (
    <span
      ref={node}
      className="grid size-full place-items-center overflow-hidden rounded-[inherit]"
    >
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          className="size-full object-cover"
          onError={() => setUrl("")}
        />
      ) : url === "" ? (
        fallback
      ) : null}
    </span>
  )
}

export function CacheButton({ scope }: { scope: ReadScope }) {
  const { showToast } = useAnimatedToast()
  const [busy, setBusy] = useState(false)
  async function clear() {
    const api = window.desktop?.sdkMedia
    if (!api || busy) return
    setBusy(true)
    try {
      const result = await api.clear(scope)
      if (!result.ok) throw Error(result.error.message)
      showToast({
        status: "success",
        title: "清除缓存 " + result.data.removed + " 项，跳过使用中 " + result.data.skipped + " 项",
      })
    } catch {
      showToast({ status: "error", title: "未能清理当前账号的缓存" })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      title="清除本账号的空闲缓存，不删除聊天记录和待发任务"
      onClick={() => void clear()}
    >
      清理空闲缓存
    </Button>
  )
}

// 菜单和气泡共用本次展示的资源句柄；另存、预览仍在 Main 独立复核当前键。
export const SdkAttachmentContext = createContext<{
  lease?: MediaLease
  saved: boolean
  busy?: "acquire" | "save" | "preview" | "reveal"
  downloadedBytes: number
  error: string
  download: () => Promise<MediaLease | undefined>
  reset: () => void
  action: (kind: "preview" | "save" | "reveal") => Promise<void>
} | null>(null)

export function Attachment({
  scope,
  item,
  children,
}: {
  scope: ReadScope
  item: MediaItem
  children?: ReactNode
}) {
  const api = window.desktop!.sdkMedia!
  const active = useRef<MediaOpen | null>(null)
  const transfer = useRef<MediaOpen | null>(null)
  const [saved, setSaved] = useState(false)
  const [lease, setLease] = useState<MediaLease>()
  const [busy, setBusy] = useState<"acquire" | "save" | "preview" | "reveal">()
  const [progress, setProgress] = useState<MediaProgress>()
  const [message, setMessage] = useState("")
  const { showToast } = useAnimatedToast()
  useEffect(
    () => () => {
      if (active.current) release(api, active.current)
      if (transfer.current) release(api, transfer.current)
      transfer.current = null
      active.current = null
    },
    [api],
  )
  function reset() {
    if (transfer.current) {
      release(api, transfer.current)
      transfer.current = null
      setBusy(undefined)
      setProgress(undefined)
      return
    }
    if (active.current) release(api, active.current)
    active.current = null
    setLease(undefined)
    setBusy(undefined)
    setProgress(undefined)
    setMessage("")
  }
  const { targetId, viewId } = scope
  useEffect(() => {
    if (item.kind !== "file" && item.kind !== "video") return
    let live = true
    const stop = api.onSaved((keys) => {
      if (live && keys.includes(item.key)) setSaved(true)
    })
    void api
      .saved({ targetId, viewId, key: item.key })
      .then((result) => {
        if (live && result.ok && result.data) setSaved(true)
      })
      .catch(() => {})
    return () => {
      live = false
      stop()
    }
  }, [api, targetId, viewId, item.key, item.kind])
  const download = useCallback(async () => {
    if (active.current) return
    const input = (active.current = mediaRequest({ targetId, viewId }, item.key))
    setMessage("")
    setBusy("acquire")
    const stop = api.onProgress((event) => {
      if (active.current === input && event.requestId === input.requestId) setProgress(event)
    })
    try {
      const reply = await api.acquire(input)
      if (active.current !== input) {
        if (reply.ok) release(api, input)
        return
      }
      if (!reply.ok) throw Error(reply.error.message)
      setLease(reply.data)
      return reply.data
    } catch (error) {
      if (active.current === input) {
        reset()
        setMessage(error instanceof Error ? error.message : "附件下载失败")
      }
    } finally {
      stop()
      if (active.current === input) setBusy(undefined)
    }
  }, [api, targetId, viewId, item.key])
  const automatic = !!children && item.kind === "image"
  useEffect(() => {
    if (!automatic) return
    // 严格模式会在同一轮内挂载、清理、再挂载。只让仍然在场的气泡启动共享下载。
    let live = true
    queueMicrotask(() => {
      if (live) void download()
    })
    return () => {
      live = false
    }
  }, [automatic, download])
  async function action(kind: "preview" | "save" | "reveal") {
    if (busy || transfer.current) return
    const input = mediaRequest(scope, item.key)
    transfer.current = input
    setProgress(undefined)
    const stop = api.onProgress((event) => {
      if (transfer.current === input && event.requestId === input.requestId) setProgress(event)
    })
    setBusy(kind)
    setMessage("")
    try {
      const reply = await api[kind](input)
      if (transfer.current !== input) return
      if (!reply.ok) throw Error(reply.error.message)
      if (kind === "save" && reply.data) showToast({ status: "success", title: "文件已另存" })
    } catch (error) {
      if (transfer.current === input)
        setMessage(error instanceof Error ? error.message : "操作未完成")
    } finally {
      stop()
      if (transfer.current === input) {
        transfer.current = null
        setBusy(undefined)
        setProgress(undefined)
      }
    }
  }
  if (children)
    return (
      <SdkAttachmentContext.Provider
        value={{
          lease,
          saved,
          busy,
          downloadedBytes: progress?.bytes ?? 0,
          error: message,
          download,
          reset,
          action,
        }}
      >
        {children}
        {message && (
          <p role="alert" className="text-xs text-destructive">
            {message}
          </p>
        )}
      </SdkAttachmentContext.Provider>
    )
  const canPreview = item.kind === "image" || item.kind === "video"
  const size = lease?.sizeBytes ?? item.sizeBytes
  const duration = item.durationMs ? Math.ceil(item.durationMs / 1000) + " 秒" : ""
  const failed = () => setMessage("无法显示此格式，仍可另存文件")
  return (
    <div className="mt-1 grid max-w-full gap-2 whitespace-normal" data-media={item.kind}>
      {lease && item.kind === "image" && (
        <button type="button" aria-label="放大图片" onClick={() => void action("preview")}>
          <img
            src={lease.url}
            alt={item.name}
            className="max-h-56 max-w-full rounded-lg object-contain"
            draggable={false}
            onError={failed}
          />
        </button>
      )}
      {lease && item.kind === "video" && (
        <video
          src={lease.url}
          className="max-h-64 w-80 max-w-full rounded-lg bg-black"
          controls
          controlsList="nodownload"
          preload="metadata"
          onError={failed}
        />
      )}
      {lease && item.kind === "voice" && (
        <audio
          src={lease.url}
          className="max-w-full"
          controls
          controlsList="nodownload"
          preload="metadata"
          onError={failed}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {duration && <span>{duration}</span>}
        {!!size && <span>{fileSize(size)}</span>}
        {item.kind === "file" ? (
          busy ? (
            <Button size="sm" variant="outline" onClick={reset}>
              取消下载
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void action(saved ? "reveal" : "save")}
            >
              {saved ? "打开所在文件夹" : "下载文件"}
            </Button>
          )
        ) : !lease ? (
          busy === "acquire" ? (
            <>
              <span role="status">
                下载中{" "}
                {progress
                  ? fileSize(progress.bytes) +
                    (progress.total ? " / " + fileSize(progress.total) : "")
                  : ""}
              </span>
              <Button size="sm" variant="outline" onClick={reset}>
                取消下载
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void download()}>
              {{ image: "查看图片", video: "加载视频", voice: "加载语音" }[item.kind]}
            </Button>
          )
        ) : (
          <>
            {canPreview && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void action("preview")}
              >
                独立预览
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy}
              onClick={() => void action("save")}
            >
              另存为
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={reset}>
              收起
            </Button>
          </>
        )}
      </div>
      {message && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
    </div>
  )
}

export function useSdkAssetUrl(scope?: ReadScope, item?: MediaItem) {
  const [url, setUrl] = useState<string>()
  const targetId = scope?.targetId,
    viewId = scope?.viewId,
    key = item?.key
  useEffect(() => {
    setUrl(undefined)
    const api = window.desktop?.sdkMedia
    if (!api || !targetId || !viewId || !key) return
    let live = true
    const request = mediaRequest({ targetId, viewId }, key)
    void api
      .acquire(request)
      .then((result) => {
        if (!live) {
          if (result.ok) release(api, request)
          return
        }
        if (result.ok) setUrl(result.data.url)
      })
      .catch(() => {})
    return () => {
      live = false
      release(api, request)
    }
  }, [targetId, viewId, key])
  return url
}
