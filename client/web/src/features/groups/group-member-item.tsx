import { MinusSquare } from "@/components/icons"
import type { ClientConversationMember } from "@/lib/client-data-api"
import { getMemberDisplayName } from "./group-members"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import { Button } from "@/components/ui/button"
import { UserProfilePopover } from "@/components/user-profile-popover"

export function GroupMemberItem({
  canRemove,
  member,
  onRemove,
}: {
  canRemove: boolean
  member: ClientConversationMember
  onRemove: () => void
}) {
  const displayName = getMemberDisplayName(member)
  const content = <GroupMemberItemContent member={member} />

  return (
    <div className="group/member flex min-w-0 items-center gap-1 rounded-md hover:bg-muted">
      {member.type === "user" ? (
        <UserProfilePopover
          fallbackProfile={member}
          triggerClassName="flex min-w-0 flex-1 items-center gap-3 px-2 py-1.5 text-sm"
          userId={member.id}
        >
          {content}
        </UserProfilePopover>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3 px-2 py-1.5 text-sm">
          {content}
        </div>
      )}
      {canRemove && (
        <Button
          aria-label={`移出 ${displayName}`}
          className="pointer-events-none mr-1 opacity-0 transition-opacity group-hover/member:pointer-events-auto group-hover/member:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onRemove()
          }}
          size="icon-sm"
          title="移出群聊"
          type="button"
          variant="ghost"
        >
          <MinusSquare className="size-4" />
        </Button>
      )}
    </div>
  )
}

function GroupMemberItemContent({
  member,
}: {
  member: ClientConversationMember
}) {
  const displayName = getMemberDisplayName(member)

  return (
    <>
      <Avatar className="size-8 rounded-sm bg-muted after:rounded-sm">
        {member.avatar && (
          <ProfileAvatarImage
            ownerId={member.id}
            ownerKind={member.type}
            alt={displayName}
            className="rounded-sm"
            src={member.avatar}
          />
        )}
        <AvatarFallback className="rounded-sm">
          {getInitial(displayName)}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="truncate">{displayName}</div>
        <div className="truncate text-xs text-muted-foreground">
          {getMemberRoleLabel(member)}
        </div>
      </div>
    </>
  )
}

function getMemberRoleLabel(member: ClientConversationMember) {
  if (member.type === "app") {
    return "应用"
  }
  if (member.role === "owner") {
    return "群主"
  }
  if (member.role === "admin") {
    return "管理员"
  }

  return "成员"
}

function getInitial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?"
}
