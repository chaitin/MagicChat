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
      ? JSON.stringify([sdk.identity.user.id, ownerKind, ownerId, src])
      : null
  const [resolved, setResolved] = React.useState<{
    key: string
    url?: string
  }>()
  React.useEffect(() => {
    if (!sdk || !ownerId || !key) return
    let active = true
    void sdk.client.avatars.get(ownerKind, ownerId).then(
      (avatar) => {
        if (active) setResolved({ key, url: avatar?.localUri ?? src })
      },
      () => {
        if (active) setResolved({ key, url: src })
      }
    )
    return () => {
      active = false
    }
  }, [sdk, key, src, ownerKind, ownerId])
  return (
    <AvatarImage
      src={key ? (resolved?.key === key ? resolved.url : undefined) : src}
      {...props}
    />
  )
}
