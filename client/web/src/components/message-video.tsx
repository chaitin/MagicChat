import * as React from "react"
import { VideoOff } from "lucide-react"
import { useSdk } from "@/sdk/context"
import { useAttachmentUrl } from "@/sdk/use-attachment-url"

import {
  readTemporaryFileURLs,
  type ClientVideoMessageBody,
} from "@/lib/client-data-api"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

export function MessageVideo({
  roundedBottom = true,
  video,
}: {
  roundedBottom?: boolean
  video: ClientVideoMessageBody
}) {
  const [playbackErrorURL, setPlaybackErrorURL] = React.useState("")
  const client = useSdk()?.client
  const cachedUrl = useAttachmentUrl(video.fileId)
  const [source, setSource] = React.useState<{
    error: boolean
    fileId: string
    url: string | null
  } | null>(null)

  React.useEffect(() => {
    if (video.localURL) return
    let active = true
    async function resolveVideo() {
      const state = await client?.attachments.getState(video.fileId)
      if (!active || state?.status === "expired")
        throw new Error("attachment_unavailable")
      if (state?.status === "downloaded")
        return [{ fileId: video.fileId, url: await cachedUrl() }]
      // 未缓存的视频交给浏览器按范围读取，不预下载整段视频。
      return readTemporaryFileURLs([video.fileId])
    }
    resolveVideo()
      .then((urls) => {
        if (!active) return
        const value =
          urls.find((item) => item.fileId === video.fileId) ?? urls[0]
        if (!value) throw new Error("missing read url")
        setSource({ error: false, fileId: video.fileId, url: value.url })
      })
      .catch(() => {
        if (active) {
          setSource({ error: true, fileId: video.fileId, url: null })
        }
      })
    return () => {
      active = false
    }
  }, [video.fileId, video.localURL, client, cachedUrl])

  const current = video.localURL
    ? { error: false, fileId: video.fileId, url: video.localURL }
    : source?.fileId === video.fileId
      ? source
      : null
  if (current?.error || (current?.url && playbackErrorURL === current.url)) {
    return (
      <div
        className={cn(
          "flex aspect-video w-80 max-w-[65vw] items-center justify-center gap-2 rounded-sm bg-muted text-sm text-muted-foreground",
          !roundedBottom && "rounded-b-none"
        )}
      >
        <VideoOff className="size-5" />
        视频加载失败
      </div>
    )
  }
  if (!current?.url) {
    return (
      <Skeleton
        className={cn(
          "aspect-video w-80 max-w-[65vw] rounded-sm",
          !roundedBottom && "rounded-b-none"
        )}
      />
    )
  }
  return (
    <video
      className={cn(
        "aspect-video w-80 max-w-[65vw] rounded-sm bg-black object-contain",
        !roundedBottom && "rounded-b-none"
      )}
      controls
      onError={() => setPlaybackErrorURL(current.url ?? "")}
      playsInline
      preload="metadata"
      src={current.url}
    />
  )
}
