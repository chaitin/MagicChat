import type { SDKClient, SDKSession, DirectoryGroup, MemberRef, MemberRole } from "@/adapters/sdk/contracts"
import type { SDKProfile } from "./directory-model"
import { sdkConversationCard } from "@/features/messages/sdk-conversation-model"

type Conversations = Pick<SDKSession["client"]["conversations"], "create" | "get" | "restore">
export type ChatTarget = SDKProfile | { type: "create"; userIds: string[] }
export const defaultGroupName = "新建群聊"
const assistantId = "00000000-0000-0000-0000-000000000001"
const roles: MemberRole[] = ["owner", "admin", "member"]

export type MemberChange =
  | { type: "invite"; groupId: string; userIds: string[] }
  | {
      type: "promote" | "demote" | "remove"
      groupId: string
      member: MemberRef
      role: MemberRole
      name: string
    }

function roleOf(group: DirectoryGroup, target: MemberRef) {
  return roles.find((role) => group.members?.[target.type]?.[role]?.includes(target.id))
}

export function groupUsers(group: DirectoryGroup) {
  return roles.flatMap((role) => group.members?.user[role] ?? [])
}

export function canInvite(group: DirectoryGroup, self: string) {
  return group.joined && !!group.myRole && roleOf(group, { type: "user", id: self }) === group.myRole
}

export function manageableRole(group: DirectoryGroup, self: string, target: MemberRef) {
  if (!canInvite(group, self) || (group.myRole !== "owner" && group.myRole !== "admin")) return null
  if (target.type === "user" ? target.id === self : target.id === assistantId) return null
  const role = roleOf(group, target)
  return role === "member" || role === "admin" ? role : null
}

type MembershipClient = {
  contacts: Pick<SDKSession["client"]["contacts"], "getGroup">
  groups: Pick<SDKSession["client"]["groups"], "addMembers" | "removeMember" | "setMemberRole">
}

export type GroupExit = { type: "leave" | "dissolve"; groupId: string; name: string; myRole: MemberRole }

export type GroupSetting = { groupId: string; name: string } & (
  | { type: "join" }
  | { type: "visibility"; value: "public" | "private" }
  | { type: "avatar"; source: string }
)

export type GroupAction = MemberChange | GroupExit | GroupSetting
type GroupWriter = MembershipClient & {
  groups: Pick<SDKClient["groups"], "join" | "setAvatar" | "setVisibility" | "leave" | "dissolve">
  conversations: Pick<SDKClient["conversations"], "get">
}

// 入群已受理后即使会话尚未同步，也只能重读，不能再执行一次加入。
export async function executeGroupAction(
  api: GroupWriter,
  self: string,
  action: GroupAction,
  live: () => boolean,
) {
  const result =
    action.type === "join" || action.type === "visibility" || action.type === "avatar"
      ? await changeGroupSetting(api, self, action, live)
      : "myRole" in action
        ? await exitGroup(api, self, action, live)
        : await applyMemberChange(api, self, action, live)
  if (!result || !live()) return null
  if (action.type !== "join") return { kind: action.type, pending: result.syncPending }
  const row = await api.conversations.get(action.groupId, { refresh: result.syncPending }).catch(() => null)
  if (!live()) return null
  const conversation =
    row?.type === "group" && row.id === action.groupId && !row.hidden ? sdkConversationCard(row) : null
  return { kind: "join" as const, conversation }
}

export async function changeGroupSetting(
  client: {
    contacts: MembershipClient["contacts"]
    groups: Pick<SDKSession["client"]["groups"], "join" | "setAvatar" | "setVisibility">
  },
  self: string,
  change: GroupSetting,
  live: () => boolean,
) {
  if (!live()) return null
  const group = await client.contacts.getGroup(change.groupId, { refresh: true, full: true })
  if (!live()) return null
  if (!group || group.id !== change.groupId || group.name !== change.name) throw Error("membership_changed")
  if (change.type === "join") {
    if (group.joined || group.visibility !== "public") throw Error("membership_changed")
    return client.groups.join(group.id)
  }
  if (!canInvite(group, self) || (group.myRole !== "owner" && group.myRole !== "admin"))
    throw Error("membership_changed")
  if (change.type === "avatar") return client.groups.setAvatar(group.id, { source: change.source })
  if (group.myRole !== "owner" || group.visibility !== (change.value === "public" ? "private" : "public"))
    throw Error("membership_changed")
  return client.groups.setVisibility(group.id, change.value)
}

export async function exitGroup(
  client: {
    contacts: MembershipClient["contacts"]
    groups: Pick<SDKSession["client"]["groups"], "leave" | "dissolve">
  },
  self: string,
  change: GroupExit,
  live: () => boolean,
) {
  if (!live()) return null
  const group = await client.contacts.getGroup(change.groupId, { refresh: true, full: true })
  if (!live()) return null
  // 用户确认的是指定群和指定动作。确认期间转让群主、改名或撤权都必须重新确认。
  if (
    !group ||
    group.id !== change.groupId ||
    group.name !== change.name ||
    group.myRole !== change.myRole ||
    !canInvite(group, self) ||
    (group.myRole === "owner" ? "dissolve" : "leave") !== change.type
  )
    throw Error("membership_changed")
  return client.groups[change.type](group.id)
}

// 确认框停留期间可能退群、被降权或目标已换角色。按当前账号重新读取，再决定是否发出一次写操作。
export async function applyMemberChange(
  client: MembershipClient,
  self: string,
  change: MemberChange,
  live: () => boolean,
) {
  if (!live()) return null
  const { groupId } = change
  const group = await client.contacts.getGroup(groupId, { refresh: true, full: true })
  if (!live()) return null
  if (!group || group.id !== groupId || !group.members || !canInvite(group, self))
    throw Error("membership_changed")
  if (change.type === "invite") {
    const users = groupUsers(group)
    const ids = selectedUsers(
      change.userIds,
      self,
      users.map((id) => ({ type: "user", id })),
    )
    if (!ids.length || ids.length !== change.userIds.length) throw Error("membership_changed")
    const appCount = roles.reduce((n, role) => n + group.members!.app[role].length, 0)
    if (users.length + appCount + ids.length > 1000) throw Error("member_limit")
    return client.groups.addMembers(
      groupId,
      ids.map((id) => ({ type: "user", id })),
    )
  }
  const { member, role } = change
  if (manageableRole(group, self, member) !== role) throw Error("membership_changed")
  if (change.type === "remove") return client.groups.removeMember(groupId, member)
  if ((change.type === "promote") !== (role === "member")) throw Error("membership_changed")
  return client.groups.setMemberRole(groupId, member, change.type === "promote" ? "admin" : "member")
}

export function selectedUsers(userIds: string[], self: string, members: MemberRef[] = []) {
  const excluded = new Set([
    self.toLowerCase(),
    ...members.filter((m) => m.type === "user").map((m) => m.id.toLowerCase()),
  ])
  return [...new Set(userIds.map((id) => id.toLowerCase()))].filter((id) => id && !excluded.has(id))
}

export async function openDirectoryChat(
  api: Conversations,
  self: string,
  target: ChatTarget,
  live: () => boolean,
) {
  if (!live()) return null
  let id: string
  let refresh = true
  if (target.type === "group") {
    if (!target.joined) throw Error("not_joined")
    id = target.id
    refresh = false
  } else if (target.type === "create") {
    const memberIds = selectedUsers(target.userIds, self)
    if (!memberIds.length || memberIds.length > 998) throw Error("invalid_members")
    const result = await api.create({ type: "group", name: defaultGroupName, memberIds, appIds: [] })
    id = result.id
    refresh = result.syncPending
  } else {
    if (target.type === "user" && target.id.toLowerCase() === self.toLowerCase()) throw Error("self")
    const result = await api.create(
      target.type === "user" ? { type: "direct", userId: target.id } : { type: "app", appId: target.id },
    )
    id = result.id
    refresh = result.syncPending
  }
  // 新会话不一定已进入首屏。按回执 ID 读取，失败只提示同步，绝不再次执行创建。
  if (!live()) return null
  const expected = target.type === "user" ? "direct" : target.type === "app" ? "app" : "group"
  try {
    let row = await api.get(id, { refresh })
    if (row?.id === id && row.type === expected && row.hidden && target.type === "group" && live()) {
      await api.restore(id)
      if (!live()) return null
      row = await api.get(id, { refresh: true })
    }
    if (!live()) return null
    if (!row || row.hidden || row.id !== id || row.type !== expected) throw Error("conversation_unavailable")
    if (
      (target.type === "user" || target.type === "app") &&
      row.entityProfile &&
      (row.entityProfile.type !== target.type || row.entityProfile.id !== target.id)
    )
      throw Error("account_mismatch")
    return sdkConversationCard(row)
  } catch {
    throw Error(target.type === "create" ? "group_created" : "conversation_unavailable")
  }
}
