import type { ClientConversation } from "@/lib/client-data-api"

export function getConversationAvatarType(
  conversation: ClientConversation
): "direct" | "group" | "app" {
  if (conversation.type === "topic") {
    return conversation.topic?.parentConversationType ?? "group"
  }
  return conversation.type
}

export function getConversationAvatarName(conversation: ClientConversation) {
  if (conversation.type === "topic") {
    return conversation.topic?.parentConversationName || conversation.name
  }
  return conversation.name
}

export function getConversationAvatarOwner(
  conversation: ClientConversation,
  selfId?: string
) {
  const type = getConversationAvatarType(conversation)
  if (type === "group")
    return conversation.type === "topic"
      ? conversation.topic?.parentConversationId
      : conversation.id
  const members = conversation.members
  return members?.find((member) =>
    type === "app"
      ? member.type === "app"
      : member.type === "user" && (members.length === 1 || member.id !== selfId)
  )?.id
}

export function getConversationDisplayName(conversation: ClientConversation) {
  const name = conversation.name.trim()
  const parentName = conversation.topic?.parentConversationName.trim()

  return conversation.type === "topic" && parentName
    ? `${name} - ${parentName}`
    : name
}
