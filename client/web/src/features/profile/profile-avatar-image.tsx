import * as React from "react"
import type { HeldAvatar } from "@sdk"
import { AvatarImage } from "@/components/ui/avatar"
import { useSdk } from "@/sdk/context"
import { WorkspaceContext } from "@/lib/workspace-context"

function release(avatar?: HeldAvatar | null) {
  void avatar?.release().catch(() => {})
}

// 同一实体换图时保留上一份句柄，拿到替换图或离开视图才释放。
export function ProfileAvatarImage({
  ownerId,
  ownerKind = "user",
  localPreview = false,
  src,
  ...props
}: React.ComponentProps<typeof AvatarImage> & {
  ownerId: string | null | undefined
  ownerKind?: "user" | "app" | "group"
  localPreview?: boolean
}) {
  const sdk = useSdk()
  const workspace = React.useContext(WorkspaceContext)
  const preview = localPreview && src?.startsWith("data:image/")
  const key =
    sdk && ownerId && src && !preview
      ? JSON.stringify([sdk.identity.user.id, ownerKind, ownerId])
      : null
  const [resolved, setResolved] = React.useState<{
    sdk: typeof sdk
    key: string
    url?: string
  }>()
  const held = React.useRef<HeldAvatar | null>(null)
  React.useEffect(() => () => {
    release(held.current)
    held.current = null
  }, [sdk, key])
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
            ? await sdk.client.avatars.acquire(ownerKind, ownerId, {
                cacheOnly: true,
              })
            : await sdk.client.avatars.acquire(ownerKind, ownerId)
        if (!active) return release(avatar)
        // 资料失效也会发出变更事件，缓存未命中时不要覆盖仍可用的旧图。
        if (avatar || mode === "online") {
          const previous = held.current
          held.current = avatar
          setResolved({ sdk, key, url: avatar?.localUri })
          release(previous)
          if (!avatar?.stale) {
            unsubscribe()
            return
          }
        }
      } catch (error) {
        if (!active) return
        // 临时断网保留同一实体的本地图；失权等错误不得回退到原地址。
        const code =
          error && typeof error === "object" && "code" in error
            ? error.code
            : undefined
        if (code !== "network" && code !== "offline") {
          release(held.current)
          held.current = null
          setResolved({ sdk, key })
        }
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
          : preview || (workspace && !sdk)
            ? src || undefined
            : undefined
      }
      {...props}
    />
  )
}
