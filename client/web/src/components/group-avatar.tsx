import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import { UserMultiple } from "@/components/icons"

import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"

type GroupAvatarProps = {
  groupId?: string
  avatar?: string
  className?: string
  name: string
}

export function GroupAvatar({
  groupId,
  avatar = "",
  className,
  name,
}: GroupAvatarProps) {
  return (
    <Avatar
      className={cn("size-8 rounded-sm bg-muted after:rounded-sm", className)}
    >
      {avatar && (
        <ProfileAvatarImage
          ownerKind="group"
          ownerId={groupId}
          alt={name}
          className="rounded-sm"
          src={avatar}
        />
      )}
      <AvatarFallback
        aria-label={name}
        className="overflow-hidden rounded-sm bg-muted p-0"
      >
        <div className="flex size-full items-center justify-center">
          <UserMultiple className="size-1/2 text-muted-foreground" />
        </div>
      </AvatarFallback>
    </Avatar>
  )
}
