import type { EntityReference } from "@/domain/entities/entity-profile"
import { defaultGroupName, type GroupAction } from "./directory-actions"
import { type GroupField } from "./directory-model"

export type Page = EntityReference | { type: "members" | GroupField; id: string }
export type Confirmation = Exclude<GroupAction, { type: "avatar" }> | { type: "create"; userIds: string[] }
export const actionNames = {
  join: "加入群聊",
  avatar: "修改群头像",
  visibility: "修改可见范围",
  create: "创建群聊",
  invite: "添加成员",
  promote: "设为管理员",
  demote: "取消管理员",
  remove: "移出群聊",
  leave: "退出群聊",
  dissolve: "解散群聊",
}

export function confirmText(change: Confirmation) {
  if (change.type === "create")
    return "将邀请 " + change.userIds.length + " 位联系人加入「" + defaultGroupName + "」，并发送群通知。"
  if (change.type === "invite") return "确认邀请选中的 " + change.userIds.length + " 位联系人加入当前群聊？"
  const name = "「" + change.name + "」"
  if (change.type === "join") return "确认加入公开群组" + name + "？加入后会成为该群成员。"
  if (change.type === "visibility")
    return change.value === "public"
      ? "将" + name + "设为公开群组？其他用户将能在公开群组中找到并加入该群。"
      : "将" + name + "设为私有群组？该群将从公开群组中移除，现有成员不受影响。"
  if (change.type === "dissolve")
    return "确认解散" + name + "？解散后，所有成员将无法继续访问该群聊。此操作无法撤销。"
  if (change.type === "leave") return "确认退出" + name + "？退出后，你将无法继续接收该群聊的消息。"
  if (change.type === "remove") return "将" + name + "移出当前群聊？该成员将失去群聊访问权限。"
  return change.type === "promote"
    ? "将" + name + "设为当前群聊的管理员？"
    : "取消" + name + "的群管理员权限？"
}
