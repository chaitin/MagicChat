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
    let retry = false
    const load = async () => {
      loading = true
      retry = false
      try {
        const avatar = await sdk.client.avatars.get(ownerKind, ownerId)
        if (!active) return
        setResolved({ sdk, key, url: avatar?.localUri })
        if (!avatar?.stale) {
          unsubscribe()
          return
        }
      } catch (error) {
        if (!active) return
        const network =
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "network"
        setResolved({
          sdk,
          key,
          url: ownerKind === "group" && !network ? undefined : src,
        })
      }
      loading = false
      if (retry) void load()
    }
    // 读取期间恢复连接也不能漏掉；拿到当前图或确认无图后停止监听。
    const unsubscribe = sdk.client.subscribe((event) => {
      if (event.name !== "connection.changed" || event.data !== "ready") return
      if (loading) retry = true
      else void load()
    })
    void load()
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
