import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"

export function SelectionListAvatar({
  avatar,
  ownerId,
  ownerKind,
  name,
}: {
  avatar?: string
  ownerId: string | undefined
  ownerKind?: "user" | "app"
  name: string
}) {
  const displayName = name.trim()

  return (
    <Avatar className="rounded-sm bg-muted after:rounded-sm" data-size="sm">
      {avatar && (
        <ProfileAvatarImage
          ownerId={ownerId}
          ownerKind={ownerKind}
          alt={displayName}
          className="rounded-sm"
          src={avatar}
        />
      )}
      <AvatarFallback className="rounded-sm">
        {Array.from(displayName)[0]?.toUpperCase() ?? "?"}
      </AvatarFallback>
    </Avatar>
  )
}
