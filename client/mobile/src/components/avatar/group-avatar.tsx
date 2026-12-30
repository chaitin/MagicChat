import { AppAvatar, type AppAvatarProps } from "@/components/avatar/app-avatar"
import type { ServerTarget } from "@/core/server-target"

export function GroupAvatar({ avatar, entityId, name, server, size = "$4" }: {
  avatar: string
  entityId?: string
  name: string
  server: ServerTarget
  size?: AppAvatarProps["size"]
}) {
  return <AppAvatar accessibilityLabel={name} avatar={avatar} entityId={entityId} server={server} size={size} type="group" />
}
