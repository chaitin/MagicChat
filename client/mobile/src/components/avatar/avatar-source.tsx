import { createContext, useEffect, useState, type ReactElement } from "react"
import { Image, Platform, StyleSheet } from "react-native"
import { Image as Thumbnail, type ImageLoadEventData } from "expo-image"
import { MOBILE_PERF_ENABLED, recordMobilePerf } from "@/diagnostics/mobile-perf"
import { trackResource } from "@/diagnostics/mobile-memory"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { EntityReference } from "@/domain/entities/entity-profile"
import type { ClientConversationTopic } from "@/core/models"

export type AvatarLoader = ((
  server: ServerTarget,
  entity: EntityReference,
  signal: AbortSignal,
  refresh?: boolean,
  chatVersion?: string,
) => Promise<ResolvedResource | null>) & { invalidate?: () => void }
export const AvatarSource = createContext<AvatarLoader | null>(null)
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
  chatVersion,
  render,
}: {
  load: AvatarLoader
  id: string
  kind: EntityReference["type"]
  server: ServerTarget
  chatVersion?: string
  render: RenderAvatar
}) {
  const [image, setImage] = useState<ResolvedResource | null>(null)
  const [retry, setRetry] = useState(false)
  const { id: scope, url } = server
  const version = Platform.OS === "android" ? chatVersion : undefined
  useEffect(() => trackResource(version ? "chatAvatars" : "avatars"), [version])
  useEffect(() => {
    const cancel = new AbortController()
    void load({ id: scope, url }, { id, type: kind }, cancel.signal, retry, version).then(
      (image) => {
        if (!cancel.signal.aborted) setImage(image)
      },
      () => {
        if (!cancel.signal.aborted) setImage(null)
      },
    )
    return () => cancel.abort()
  }, [load, scope, url, id, kind, retry, version])
  if (!image) return render()
  const { uri, mimeType } = image
  function onError() {
    setImage(null)
    setRetry(true)
  }
  // 只给聊天小头像使用 Glide 内存复用。文件由 SDK 按账号隔离、换图更换文件名，不另存磁盘副本。
  if (Platform.OS === "android" || mimeType === "image/gif" || mimeType === "image/svg+xml") {
    return render(
      <Thumbnail
        source={{ uri }}
        recyclingKey={uri}
        contentFit="cover"
        autoplay={false}
        allowDownscaling
        cachePolicy={version && !retry ? "memory" : "none"}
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
