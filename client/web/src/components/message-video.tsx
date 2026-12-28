import * as React from "react"
import { VideoOff } from "@/components/icons"
import { useSdk } from "@/sdk/context"
import { useAttachmentUrl } from "@/sdk/use-attachment-url"

import type { ClientVideoMessageBody } from "@/lib/client-data-api"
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
  const [renewal, setRenewal] = React.useState<{
    fileId: string
    client: typeof client
  }>()
  const renewed = renewal?.fileId === video.fileId && renewal.client === client
  const [source, setSource] = React.useState<{
    client: typeof client
    renewed: boolean
    remote: boolean
    error: boolean
    fileId: string
    url: string | null
  } | null>(null)

  React.useEffect(() => {
    if (video.localURL) return
    let active = true
    async function resolveVideo() {
      if (!client) throw new Error("attachment_unavailable")
      const state = await client.attachments.getState(video.fileId)
      if (!active || state?.status === "expired")
        throw new Error("attachment_unavailable")
      if (state?.status === "downloaded")
        return { url: await cachedUrl(), remote: false }
      // 未缓存的视频交给浏览器按范围读取，不预下载整段视频。
      return {
        url: await client.attachments.playbackUrl(video.fileId),
        remote: true,
      }
    }
    resolveVideo()
      .then(({ url, remote }) => {
        if (!active) return
        if (!url) throw new Error("missing read url")
        setSource({
          client,
          renewed,
          remote,
          error: false,
          fileId: video.fileId,
          url,
        })
      })
      .catch(() => {
        if (active) {
          setSource({
            client,
            renewed,
            remote: false,
            error: true,
            fileId: video.fileId,
            url: null,
          })
        }
      })
    return () => {
      active = false
    }
  }, [video.fileId, video.localURL, client, cachedUrl, renewed])

  const current = video.localURL
    ? { error: false, fileId: video.fileId, url: video.localURL, remote: false }
    : source?.fileId === video.fileId &&
        source.client === client &&
        source.renewed === renewed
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
      onError={(event) => {
        // 临时地址过期时浏览器不暴露 HTTP 状态码。仅远端资源重取一次，不重试用户中止和解码错误。
        const code = event.currentTarget.error?.code
        if (current.remote && !renewed && code !== 1 && code !== 3) {
          setRenewal({ fileId: video.fileId, client })
        } else setPlaybackErrorURL(current.url ?? "")
      }}
      playsInline
      preload="metadata"
      src={current.url}
    />
  )
}
