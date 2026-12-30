import { useEffect, useState } from "react"
import type { Client, GroupResult } from "@sdk"
import { toast } from "sonner"
import type { ClientDataContextValue as Data } from "@/lib/client-data-context"
import {
  ClientDataRequestError,
  type ClientConversation,
} from "@/lib/client-data-api"
import { cards } from "@/sdk/conversations"

type GroupActions = Pick<
  Data,
  | "createGroupConversation"
  | "joinGroupConversation"
  | "leaveGroupConversation"
  | "dissolveGroupConversation"
  | "addGroupConversationMembers"
  | "removeGroupConversationMember"
  | "updateGroupConversationName"
  | "updateGroupConversationAnnouncement"
  | "updateGroupConversationAvatar"
  | "setGroupConversationPublic"
  | "setGroupConversationPrivate"
>

export function groupActions(
  getClient: () => Client,
  onLeft: (id: string) => void
): GroupActions {
  async function card(request: Promise<GroupResult>) {
    const { id, syncPending } = await request
    // 命令已被服务端受理，补读失败也不能退回旧接口重发。
    const row = await getClient()
      .conversations.get(id, { refresh: syncPending })
      .catch(() => null)
    if (!row)
      throw new ClientDataRequestError("群操作已受理，请刷新会话，不要重复提交")
    return cards([row])[0]
  }
  async function leave(request: Promise<GroupResult>) {
    const { id, syncPending } = await request
    onLeft(id)
    if (syncPending) toast.warning("群操作已受理，本地状态待同步")
  }
  return {
    createGroupConversation: (name, memberIds, appIds = []) =>
      card(
        getClient().conversations.create({
          type: "group",
          name,
          memberIds,
          appIds,
        })
      ),
    joinGroupConversation: (id) => card(getClient().groups.join(id)),
    leaveGroupConversation: (id) => leave(getClient().groups.leave(id)),
    dissolveGroupConversation: (id) => leave(getClient().groups.dissolve(id)),
    addGroupConversationMembers: (id, users, apps = []) =>
      card(
        getClient().groups.addMembers(id, [
          ...users.map((id) => ({ type: "user" as const, id })),
          ...apps.map((id) => ({ type: "app" as const, id })),
        ])
      ),
    removeGroupConversationMember: (id, memberId, type = "user") =>
      card(getClient().groups.removeMember(id, { id: memberId, type })),
    updateGroupConversationName: (id, name) =>
      card(getClient().groups.rename(id, name)),
    updateGroupConversationAnnouncement: (id, text) =>
      card(getClient().groups.setAnnouncement(id, text)),
    updateGroupConversationAvatar: (id, source) =>
      card(getClient().groups.setAvatar(id, { source })),
    setGroupConversationPublic: (id) =>
      card(getClient().groups.setVisibility(id, "public")),
    setGroupConversationPrivate: (id) =>
      card(getClient().groups.setVisibility(id, "private")),
  }
}

// 只订阅打开的群，避免在会话列表里复制全部群名单。
export function useGroupDetails(client: Client | undefined, id: string) {
  const [detail, setDetail] = useState<
    (Partial<ClientConversation> & { client: Client; id: string }) | null
  >(null)
  useEffect(() => {
    if (!client || !id) return
    const apply = (patch: Partial<ClientConversation>) => {
      setDetail((old) => ({
        ...(old?.client === client && old.id === id ? old : {}),
        ...patch,
        id,
        client,
      }))
    }
    const stop = client.contacts.watchGroup(id, (row) =>
      apply({
        announcement: row?.announcement ?? "",
        entityRevision: row?.version,
        visibility: row?.visibility === "public" ? "public" : "private",
      })
    )
    const members = client.contacts.watch(
      { kind: "members", groupId: id },
      (rows) =>
        apply({
          members: rows.map((row) => ({
            id: row.id,
            type: row.type,
            role: row.role,
            name: row.name,
            avatar: row.avatar ?? "",
            nickname: row.type === "user" ? (row.nickname ?? "") : "",
            email: "",
            phone: "",
          })),
        }),
      () => apply({ members: [] })
    )
    return () => {
      stop()
      members()
      setDetail(null)
    }
  }, [client, id])
  if (!client || detail?.client !== client || detail.id !== id) return null
  return detail
}
