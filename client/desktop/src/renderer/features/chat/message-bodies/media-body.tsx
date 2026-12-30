import { useContext, useEffect, useRef, useState } from "react"
import {
  DocumentAttachmentIcon,
  Download01Icon,
  Folder02Icon,
  ImageNotFound01Icon,
  Loading03Icon,
  PauseCircleIcon,
  PlayCircle02Icon,
  Volume02Icon,
} from "@hugeicons/core-free-icons"
import type { DesktopMessageBody } from "../../../../shared/account-data"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useCachedMedia } from "../use-cached-media"
import { SdkAttachmentContext } from "../sdk-attachment"
import { MediaContext } from "./context"
import { MarkdownBody, TextBody } from "./text-body"
import { formatFileSize, imageThumbnailFrame, mediaUrl } from "./utils"

export function ImageBody({
  body,
  targetId,
  flush,
}: {
  body: Extract<DesktopMessageBody, { type: "image" }>
  targetId: string
  flush: boolean
}) {
  const { conversationName } = useContext(MediaContext)
  const [imageFailed, setImageFailed] = useState(false)
  const media = useCachedMedia({ targetId, fileId: body.fileId, category: "image" }, true)
  const frame = imageThumbnailFrame(body.width, body.height)
  const failed = imageFailed || media.status === "failed"

  async function openPreview() {
    if (media.sdk) {
      if (failed || !media.cached) {
        setImageFailed(false)
        media.sdk.reset()
        await media.sdk.download()
      } else await media.sdk.action("preview")
      return
    }
    const cached = media.cached ?? (await media.ensureCached())
    if (!cached) return
    await window.desktop?.media.openPreview({
      targetId,
      cacheKey: cached.cacheKey,
      conversationName,
    })
  }

  const collapsed = media.sdk && !media.cached && !media.sdk.busy && !failed
  return (
    <div className="max-w-[65vw] min-w-0" style={{ width: frame.width }}>
      <button
        type="button"
        className="relative block max-w-[65vw] overflow-hidden bg-muted text-left"
        style={frame}
        aria-label={collapsed ? "查看图片" : failed && media.sdk ? "重新加载图片" : "预览图片"}
        disabled={media.sdk ? !!media.sdk.busy : !media.cached || failed}
        onClick={() => void openPreview()}
      >
        {collapsed ? (
          <span className="absolute inset-0 grid place-items-center text-muted-foreground">
            查看图片
          </span>
        ) : failed ? (
          <span className="absolute inset-0 flex items-center justify-center gap-2 text-muted-foreground">
            <HugeiconsIcon icon={ImageNotFound01Icon} className="size-5" aria-hidden />
            图片加载失败
          </span>
        ) : media.cached ? (
          <img
            src={media.cached.resourceUrl}
            alt={body.caption || "图片消息"}
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <ImageLoadingOverlay />
        )}
      </button>
      <MediaCaption body={body} flush={flush} />
    </div>
  )
}

export function VideoBody({
  body,
  targetId,
  flush,
}: {
  body: Extract<DesktopMessageBody, { type: "video" }>
  targetId: string
  flush: boolean
}) {
  const { conversationName } = useContext(MediaContext)
  const media = useCachedMedia(
    {
      targetId,
      fileId: body.fileId,
      category: "video",
      originalName: body.name,
      contentType: body.contentType,
      expectedSizeBytes: body.sizeBytes || undefined,
    },
    false,
  )
  const downloading = media.status === "downloading" || media.status === "verifying"

  async function downloadAndOpen() {
    if (media.sdk) {
      if (media.cached || (await media.sdk.download())) await media.sdk.action("preview")
      return
    }
    const cached = media.cached ?? (await media.ensureCached())
    if (!cached) return
    await window.desktop?.media.openPreview({
      targetId,
      cacheKey: cached.cacheKey,
      conversationName,
    })
  }

  return (
    <div className="w-64 max-w-[65vw] min-w-0" title={body.name}>
      <div className="relative">
        <button
          type="button"
          className="group relative flex aspect-video w-64 max-w-full items-center justify-center overflow-hidden bg-foreground"
          aria-label={
            media.status === "verifying"
              ? "正在校验视频"
              : downloading
                ? "正在下载视频"
                : media.cached
                  ? "播放视频"
                  : "下载并播放视频"
          }
          aria-busy={downloading}
          disabled={downloading || !!media.sdk?.busy}
          onClick={() => void downloadAndOpen()}
        >
          {downloading && <span className="absolute inset-0 bg-black/35" aria-hidden />}
          <HugeiconsIcon
            icon={downloading ? Loading03Icon : PlayCircle02Icon}
            className={cn(
              "relative size-10 text-background transition-colors group-hover:text-xgui-brand-4",
              downloading && "animate-spin",
            )}
            strokeWidth={1}
            aria-hidden
          />
        </button>
        {media.sdk && <SaveButton sdk={media.sdk} video />}
      </div>
      <MediaCaption body={body} flush={flush} />
    </div>
  )
}

function SaveButton({
  sdk,
  video = false,
}: {
  sdk: NonNullable<React.ContextType<typeof SdkAttachmentContext>>
  video?: boolean
}) {
  const transferring = sdk.busy === "save" || sdk.busy === "reveal" || sdk.busy === "acquire"
  const label = transferring
    ? "取消下载"
    : sdk.saved
      ? "打开所在文件夹"
      : video
        ? "下载视频"
        : "下载文件"
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn(
        "shrink-0 hover:bg-foreground/5",
        video &&
          "absolute right-2 bottom-2 bg-black/60 text-white hover:bg-black/80 hover:text-white",
      )}
      disabled={sdk.busy === "preview"}
      aria-label={label}
      title={label}
      onClick={() => (transferring ? sdk.reset() : void sdk.action(sdk.saved ? "reveal" : "save"))}
    >
      <HugeiconsIcon
        icon={transferring ? Loading03Icon : sdk.saved ? Folder02Icon : Download01Icon}
        className={cn("size-4", transferring && "animate-spin")}
        aria-hidden
      />
    </Button>
  )
}

export function VoiceBody({
  body,
  targetId,
}: {
  body: Extract<DesktopMessageBody, { type: "voice" }>
  targetId: string
}) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const sdk = useContext(SdkAttachmentContext)
  const [state, setState] = useState<"idle" | "loading" | "playing" | "paused">("idle")
  const [elapsedMS, setElapsedMS] = useState(0)
  const loading = state === "loading"
  const playing = state === "playing"
  const displayedDuration = state === "idle" ? body.durationMS : elapsedMS
  const resource = sdk?.lease?.url
  useEffect(() => {
    if (!resource) return
    const audio = audioRef.current
    return () => {
      audio?.pause()
      audio?.removeAttribute("src")
      audio?.load()
    }
  }, [resource])

  async function togglePlayback() {
    const audio = audioRef.current
    if (!audio || loading) return
    if (playing) {
      audio.pause()
      setState("paused")
      return
    }
    setState("loading")
    try {
      if (sdk) {
        const lease = sdk.lease ?? (await sdk.download())
        if (!lease || audioRef.current !== audio) throw Error("语音不可用")
        if (audio.getAttribute("src") !== lease.url) audio.src = lease.url
      }
      await audio.play()
    } catch {
      setState("idle")
      setElapsedMS(0)
    }
  }

  return (
    <div className="flex w-80 max-w-full items-center gap-3">
      <audio
        ref={audioRef}
        preload="none"
        className="hidden"
        src={sdk ? undefined : mediaUrl(targetId, body.fileId)}
        onPlaying={() => setState("playing")}
        onWaiting={() => setState("loading")}
        onPause={() => setState((current) => (current === "idle" ? current : "paused"))}
        onTimeUpdate={(event) => setElapsedMS(event.currentTarget.currentTime * 1000)}
        onEnded={() => {
          setState("idle")
          setElapsedMS(0)
        }}
        onError={() => {
          setState("idle")
          setElapsedMS(0)
        }}
      />
      <HugeiconsIcon
        icon={Volume02Icon}
        className="size-7 shrink-0 text-foreground"
        strokeWidth={1.5}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="truncate">语音 - {formatPlaybackTime(displayedDuration)}</div>
        <div className="truncate text-xs text-muted-foreground">
          {body.transcript || "暂无文字摘要"}
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0 hover:bg-foreground/5"
        disabled={loading}
        aria-label={loading ? "正在加载语音" : playing ? "暂停语音" : "播放语音"}
        title={loading ? "正在加载" : playing ? "暂停" : "播放"}
        onClick={() => void togglePlayback()}
      >
        <HugeiconsIcon
          icon={loading ? Loading03Icon : playing ? PauseCircleIcon : PlayCircle02Icon}
          className={cn("size-4 group-hover/bubble:text-xgui-brand-5", loading && "animate-spin")}
          strokeWidth={1.5}
          aria-hidden
        />
      </Button>
    </div>
  )
}

export function FileBody({ body }: { body: Extract<DesktopMessageBody, { type: "file" }> }) {
  const { targetId } = useContext(MediaContext)
  const media = useCachedMedia(
    {
      targetId,
      fileId: body.fileId,
      category: "attachment",
      originalName: body.name,
      expectedSizeBytes: body.sizeBytes || undefined,
    },
    false,
  )
  const downloading =
    media.status === "downloading" ||
    media.status === "verifying" ||
    media.sdk?.busy === "save" ||
    media.sdk?.busy === "reveal"

  async function revealCached() {
    if (!media.cached || !window.desktop) return
    await window.desktop.media.revealCached({ targetId, cacheKey: media.cached.cacheKey })
  }

  const actionLabel = media.cached
    ? "打开文件所在文件夹"
    : downloading
      ? "正在下载文件"
      : "下载文件"
  return (
    <div className="relative flex w-80 max-w-full items-center gap-3 overflow-hidden text-left">
      <HugeiconsIcon
        icon={DocumentAttachmentIcon}
        className="size-7 shrink-0 text-foreground"
        strokeWidth={1.5}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="truncate">{body.name}</div>
        <div className="text-xs text-muted-foreground">
          {downloading
            ? `下载中 · ${formatFileSize(media.downloadedBytes)}`
            : formatFileSize(body.sizeBytes)}
        </div>
      </div>
      {media.sdk ? (
        <SaveButton sdk={media.sdk} />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 hover:bg-foreground/5"
          disabled={downloading}
          aria-label={actionLabel}
          title={actionLabel}
          onClick={() => {
            void (media.cached ? revealCached() : media.ensureCached())
          }}
        >
          <HugeiconsIcon
            icon={media.cached ? Folder02Icon : downloading ? Loading03Icon : Download01Icon}
            className={cn(
              "size-4 group-hover/bubble:text-xgui-brand-5",
              downloading && "animate-spin",
            )}
            aria-hidden
          />
        </Button>
      )}
    </div>
  )
}

function formatPlaybackTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

function MediaCaption({
  body,
  flush,
}: {
  body: Extract<DesktopMessageBody, { type: "image" | "video" }>
  flush: boolean
}) {
  if (!body.caption) return null
  return (
    <div className={cn("min-w-0 pt-2", flush && "px-3 pb-3")}>
      {body.captionType === "markdown" ? (
        <MarkdownBody content={body.caption} />
      ) : (
        <TextBody content={body.caption} />
      )}
    </div>
  )
}

function ImageLoadingOverlay() {
  return (
    <span
      className="absolute inset-0 flex items-center justify-center bg-black/35 text-white"
      aria-label="图片加载中"
    >
      <HugeiconsIcon icon={Loading03Icon} className="size-6 animate-spin" aria-hidden />
    </span>
  )
}
