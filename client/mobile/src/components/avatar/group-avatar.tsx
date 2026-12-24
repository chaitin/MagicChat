import { AppAvatar, type AppAvatarProps } from "@/components/avatar/app-avatar"
import type { AvatarMember } from "@/components/avatar/avatar-strategy"
import type { ServerTarget } from "@/core/server-target"

export type GroupAvatarMember = AvatarMember

export function GroupAvatar({ avatar, entityId, members = [], name, server, size = "$4" }: { avatar: string; entityId?: string; members?: GroupAvatarMember[]; name: string; server: ServerTarget; size?: AppAvatarProps["size"] }) {
  return <AppAvatar accessibilityLabel={name} avatar={avatar} entityId={entityId} members={members} server={server} size={size} type="group" />
}
