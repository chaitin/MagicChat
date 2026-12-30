import { createContext, useContext, useEffect, useState, type ReactElement } from "react"
import { Image, Platform, StyleSheet } from "react-native"
import { Image as Thumbnail, type ImageLoadEventData } from "expo-image"
import { MOBILE_PERF_ENABLED, recordMobilePerf } from "@/diagnostics/mobile-perf"
import { trackResource } from "@/diagnostics/mobile-memory"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { EntityReference } from "@/domain/entities/entity-profile"
import type { ClientConversationTopic } from "@/core/models"
import type { createAvatarViewport } from "./avatar-viewport"

export type AvatarLoader = ((
  server: ServerTarget,
  entity: EntityReference,
  signal: AbortSignal,
  refresh?: boolean,
  chatVersion?: string,
) => Promise<ResolvedResource | null>) & {
  invalidate?: () => void
  peek?: (server: ServerTarget, entity: EntityReference) => ResolvedResource | null
}
export const AvatarSource = createContext<AvatarLoader | null>(null)
export const ChatAvatarViewport = createContext<ReturnType<typeof createAvatarViewport> | null>(null)
export type RenderAvatar = (image?: ReactElement) => ReactElement
export type AvatarMetadata = {
  topicSender: (
    id: string,
    parentId: string,
    sourceId: string,
    seq: number,
    signal: AbortSignal,
  ) => Promise<ClientConversationTopic["sourceSender"] | undefined>
}
export const AvatarDetails = createContext<AvatarMetadata | null>(null)

function countThumbnail({ source, cacheType }: ImageLoadEventData) {
  recordMobilePerf(source.isAnimated ? "sdk.avatar_animated" : "sdk.avatar_static")
  if (cacheType === "memory") recordMobilePerf("sdk.avatar_memory")
}

export function ScopedAvatarImage({
  load,
  id,
  kind,
  server,
  chatMessageId,
  chatVersion,
  render,
}: {
  load: AvatarLoader
  id: string
  kind: EntityReference["type"]
  server: ServerTarget
  chatMessageId?: string
  chatVersion?: string
  render: RenderAvatar
}) {
  const viewport = useContext(ChatAvatarViewport)
  const [loaded, setLoaded] = useState<{ load: AvatarLoader; image: ResolvedResource | null } | null>(null)
  const [retry, setRetry] = useState(false)
  const { id: scope, url } = server
  const chat = chatVersion !== undefined
  useEffect(() => trackResource(chat ? "chatAvatars" : "avatars"), [chat])
  useEffect(() => {
    function start() {
      const cancel = new AbortController()
      const publish = (image: ResolvedResource | null) => {
        if (!cancel.signal.aborted) setLoaded({ load, image })
      }
      void load({ id: scope, url }, { id, type: kind }, cancel.signal, retry, chatVersion).then(
        publish,
        () => publish(chat && !retry ? load.peek?.({ id: scope, url }, { id, type: kind }) ?? null : null),
      )
      return () => {
        cancel.abort()
        setLoaded(null)
      }
    }
    return viewport && chatMessageId !== undefined ? viewport.watch(chatMessageId, start) : start()
  }, [load, scope, url, id, kind, retry, chat, chatVersion, chatMessageId, viewport])
  // 首次渲染不等 effect，切换客户端时不能沿用旧实例的组件状态。
  const image = loaded?.load === load ? loaded.image
    : chat && !retry ? load.peek?.(server, { id, type: kind }) : null
  if (!image) return render()
  const { uri, mimeType } = image
  function onError() {
    setLoaded({ load, image: null })
    setRetry(true)
  }
  // 只给聊天小头像使用内存复用。文件由 SDK 按账号隔离、换图更换文件名，不另存磁盘副本。
  if (chat || Platform.OS === "android" || mimeType === "image/gif" || mimeType === "image/svg+xml") {
    return render(
      <Thumbnail
        source={{ uri }}
        recyclingKey={chat ? image.identity : uri}
        contentFit="cover"
        autoplay={false}
        allowDownscaling
        cachePolicy={chat && !retry ? "memory" : "none"}
        transition={0}
        style={StyleSheet.absoluteFill}
        onLoad={MOBILE_PERF_ENABLED ? countThumbnail : undefined}
        onError={onError}
      />
    )
  }
  return render(
    <Image source={{ uri }} resizeMethod="resize" resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} onError={onError} />
  )
}
