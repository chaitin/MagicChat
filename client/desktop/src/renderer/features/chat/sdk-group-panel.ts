import type {
  DesktopConversation,
  DesktopConversationInfo,
  AddGroupMembersInput,
  ManageGroupInput,
  UploadGroupAvatarInput,
  BindConversationProjectInput,
} from "../../../shared/account-data"
import type { AuthResult } from "../../../shared/auth"

// 原会话面板只依赖这些操作及回执。SDK 分支不借用旧任务窗或通用请求通道。
export async function panelInfo(
  targetId: string,
  conversation: DesktopConversation,
): Promise<AuthResult<DesktopConversationInfo>> {
  const { sdkOffice: api, accountData } = window.desktop!
  const id = conversation.id
  if (!api) return accountData.getConversationInfo({ targetId, conversationId: id })
  if (conversation.type !== "group")
    return { ok: true, data: { members: [], projects: [], announcement: "", visibility: "" } }
  const book = await api.directory({ targetId, refresh: true })
  if (!book.ok) return book
  const group = await api.group({ targetId, id })
  if (!group.ok) return group
  const data: DesktopConversationInfo = { ...group.data, projects: [] }
  if (group.data.role === "owner" || group.data.role === "admin") {
    const projects = await accountData.listProjects(targetId)
    if (projects.ok) {
      const linked = await api.linked({ targetId, groupId: id })
      if (linked.ok) data.projects = linked.data
    }
  }
  return { ok: true, data }
}
export function addMembers(input: AddGroupMembersInput) {
  const { sdkOffice: api, accountData } = window.desktop!
  if (!api) return accountData.addGroupMembers(input)
  const { targetId, conversationId: id, memberIds, appIds } = input
  return api.editGroup({
    targetId,
    id,
    action: "invite",
    members: [
      ...memberIds.map((id) => ({ id, type: "user" as const })),
      ...appIds.map((id) => ({ id, type: "app" as const })),
    ],
  })
}
export async function bindable(targetId: string) {
  const { sdkOffice: api, accountData } = window.desktop!
  if (!api) return accountData.listBindableProjects(targetId)
  const result = await accountData.listProjects(targetId)
  return result.ok ? { ok: true as const, data: result.data.projects } : result
}
export function bindProject(input: BindConversationProjectInput) {
  const { sdkOffice: api, accountData } = window.desktop!
  if (!api) return accountData.bindConversationProject(input)
  return api.bind({
    targetId: input.targetId,
    groupId: input.conversationId,
    projectId: input.projectId,
    bind: true,
  })
}
export function groupAvatar(input: UploadGroupAvatarInput) {
  const { sdkOffice: api, accountData } = window.desktop!
  if (!api) return accountData.uploadGroupAvatar(input)
  return api.avatar({
    targetId: input.targetId,
    type: "group",
    id: input.conversationId,
    bytes: input.bytes,
  })
}
export function manageGroup(input: ManageGroupInput) {
  const { sdkOffice: api, accountData } = window.desktop!
  if (!api) return accountData.manageGroup(input)
  const { targetId, conversationId: id, action } = input,
    base = { targetId, id }
  switch (action) {
    case "public":
    case "private":
      return api.editGroup({ ...base, action: "visibility", value: action })
    case "leave":
    case "dissolve":
      return api.editGroup({ ...base, action })
    case "name":
    case "announcement":
      return api.editGroup({
        ...base,
        action: action === "name" ? "rename" : "announcement",
        value: input.value,
      })
    case "unbind-project":
      return api.bind({ targetId, groupId: id, projectId: input.projectId, bind: false })
    case "remove-member":
    case "set-member-role":
      return api.editGroup({
        ...base,
        action:
          action === "remove-member" ? "remove" : input.role === "admin" ? "promote" : "demote",
        member: { id: input.memberId, type: input.memberType },
      })
  }
}
