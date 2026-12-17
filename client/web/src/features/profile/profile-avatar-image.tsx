import * as React from "react"
import { AvatarImage } from "@/components/ui/avatar"
import { useSdk } from "@/sdk/context"

// 本地 URI 由 SDK 共享和释放，组件只负责忽略过期的读取结果。
export function ProfileAvatarImage({
  ownerId,
  ownerKind = "user",
  src,
  ...props
}: React.ComponentProps<typeof AvatarImage> & {
  ownerId: string | null | undefined
  ownerKind?: "user" | "app" | "group"
}) {
  const sdk = useSdk()
  const key =
    sdk && ownerId && src
      ? JSON.stringify([sdk.identity.user.id, ownerKind, ownerId])
      : null
  const [resolved, setResolved] = React.useState<{
    sdk: typeof sdk
    key: string
    url?: string
  }>()
  React.useEffect(() => {
    if (!sdk || !ownerId || !key) return
    let active = true
    let loading = false
    let pending: "cache" | "online" | undefined
    const load = async (mode: "cache" | "online") => {
      if (loading) {
        if (pending !== "online") pending = mode
        return
      }
      loading = true
      pending = undefined
      try {
        const avatar =
          mode === "cache"
            ? await sdk.client.avatars.get(ownerKind, ownerId, {
                cacheOnly: true,
              })
            : await sdk.client.avatars.get(ownerKind, ownerId)
        if (!active) return
        // 资料失效也会发出变更事件，缓存未命中时不要覆盖仍可用的旧图。
        if (avatar || mode === "online") {
          setResolved({ sdk, key, url: avatar?.localUri })
          if (!avatar?.stale) {
            unsubscribe()
            return
          }
        }
      } catch (error) {
        if (!active) return
        const network =
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "network"
        if (mode === "online")
          setResolved({
            sdk,
            key,
            url: ownerKind === "group" && !network ? undefined : src,
          })
      }
      loading = false
      if (pending) void load(pending)
    }
    // 读取期间的事件合并处理，拿到当前图后不再监听。
    const unsubscribe = sdk.client.subscribe((event) => {
      if (event.name === "connection.changed" && event.data === "ready") {
        void load("online")
      } else if (
        event.name === "avatar.changed" &&
        event.data.kind === ownerKind &&
        event.data.id === ownerId
      ) {
        void load("cache")
      }
    })
    void load("online")
    return () => {
      active = false
      unsubscribe()
    }
  }, [sdk, key, src, ownerKind, ownerId])
  return (
    <AvatarImage
      src={
        key
          ? resolved?.key === key && resolved.sdk === sdk
            ? resolved.url
            : undefined
          : src || undefined
      }
      {...props}
    />
  )
}
