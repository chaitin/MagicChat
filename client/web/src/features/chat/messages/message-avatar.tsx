import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import * as React from "react"
import { cn } from "@/lib/utils"
import { AppProfilePopover } from "@/components/app-profile-popover"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { UserProfilePopover } from "@/components/user-profile-popover"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"

export function MessageAvatar({
  fallback,
  fallbackClassName,
  message,
}: {
  fallback: React.ReactNode
  fallbackClassName?: string
  message: ConversationPanelMessage
}) {
  const avatar = (
    <Avatar className="mt-1 size-8 rounded-sm bg-muted after:rounded-sm">
      {message.avatar && (
        <ProfileAvatarImage
          alt={message.author}
          ownerId={message.senderAppId || message.senderUserId}
          ownerKind={message.senderAppId ? "app" : "user"}
          className="rounded-sm"
          src={message.avatar}
        />
      )}
      <AvatarFallback className={cn("rounded-sm", fallbackClassName)}>
        {fallback}
      </AvatarFallback>
    </Avatar>
  )

  return <MessageAvatarProfile message={message}>{avatar}</MessageAvatarProfile>
}

function MessageAvatarProfile({
  children,
  message,
}: {
  children: React.ReactNode
  message: ConversationPanelMessage
}) {
  if (message.senderAppId) {
    return (
      <AppProfilePopover
        appId={message.senderAppId}
        fallbackProfile={message.senderAppProfile}
        triggerAriaLabel={`${message.author}资料`}
      >
        {children}
      </AppProfilePopover>
    )
  }

  return (
    <UserProfilePopover userId={message.senderUserId}>
      {children}
    </UserProfilePopover>
  )
}
