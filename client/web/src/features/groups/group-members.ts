import type { ClientConversationMember } from "@/lib/client-data-api"

export function getMemberDisplayName(
  member: Pick<ClientConversationMember, "name" | "nickname">
) {
  return member.nickname.trim() || member.name.trim()
}

export function compareConversationMembers(
  left: ClientConversationMember,
  right: ClientConversationMember
) {
  return getConversationMemberOrder(left) - getConversationMemberOrder(right)
}

function getConversationMemberOrder(member: ClientConversationMember) {
  if (member.role === "owner") {
    return 0
  }
  if (member.role === "admin") {
    return 1
  }
  if (member.type === "app") {
    return 2
  }

  return 3
}
