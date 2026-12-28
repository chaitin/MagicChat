import { GroupAvatar } from "@/components/group-avatar"
import { useSdk } from "@/sdk/context"
import { SelectionListAvatar } from "@/components/selection-list-avatar"
import type { ClientConversation } from "@/lib/client-data-api"
import {
  getConversationAvatarName,
  getConversationAvatarOwner,
  getConversationAvatarType,
} from "@/lib/conversation-avatar-presentation"

export function ConversationSelectionAvatar({
  conversation,
}: {
  conversation: ClientConversation
}) {
  const avatarName = getConversationAvatarName(conversation)
  const sdk = useSdk()
  const ownerId = conversation.avatar
    ? getConversationAvatarOwner(conversation, sdk?.identity.user.id)
    : undefined
  const type = getConversationAvatarType(conversation)

  if (type === "group") {
    return (
      <GroupAvatar
        avatar={conversation.avatar}
        className="size-6"
        groupId={ownerId}
        name={avatarName}
      />
    )
  }

  return (
    <SelectionListAvatar
      ownerId={ownerId}
      ownerKind={type === "app" ? "app" : "user"}
      avatar={conversation.avatar}
      name={avatarName}
    />
  )
}
