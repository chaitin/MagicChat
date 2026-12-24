import { useEffect, useState, useRef } from "react"
import { Alert } from "react-native"
import type { SDKClient, DirectoryGroup } from "@/adapters/sdk/contracts"
import type { ClientConversation } from "@/core/models"
import { actionNames, type Confirmation } from "./group-confirmation"
import { executeGroupAction, openDirectoryChat, type GroupAction, type ChatTarget } from "./directory-actions"

export type DirectoryCommands = Parameters<typeof executeGroupAction>[0] &
  Pick<SDKClient, "subscribe"> & {
    conversations: Parameters<typeof openDirectoryChat>[0]
  }
export type DirectoryDestination = "exit" | "created" | "invited" | "member" | "reset"

export function useDirectoryCommands(
  api: DirectoryCommands,
  self: string,
  activeGroup: string | undefined,
  navigate: (destination: DirectoryDestination) => void,
  open: (conversation: ClientConversation) => void,
) {
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const busy = useRef(false)
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
    },
    [api],
  )

  async function openChat(target: ChatTarget) {
    if (busy.current || saving) return
    const current = generation.current
    const live = () => current === generation.current
    busy.current = true
    setSaving(true)
    setConfirm(null)
    try {
      const conversation = await openDirectoryChat(api.conversations, self, target, live)
      if (!live() || !conversation) return
      open(conversation)
    } catch (reason) {
      if (!live()) return
      const code = (reason as { code?: string })?.code
      if (reason instanceof Error && reason.message === "group_created") {
        navigate("created")
        Alert.alert("群聊已创建", "本机会话尚未同步，请返回消息列表刷新，不要重复建群。")
      } else if (reason instanceof Error && reason.message === "invalid_members") {
        Alert.alert("无法创建群聊", "请选择 1 至 998 位其他联系人。")
      } else if (target.type === "create" && code !== "offline") {
        navigate("created")
        Alert.alert("创建结果未确认", "请先核对已加入的群组，避免重复提交。")
      } else {
        Alert.alert("无法打开会话", code === "offline" ? "当前离线，请先联网。" : "请刷新通讯录后重试。")
      }
    } finally {
      busy.current = false
      if (live()) setSaving(false)
    }
  }

  async function applyGroupAction(change: GroupAction) {
    if (busy.current || (saving && change.type !== "avatar") || activeGroup !== change.groupId) return
    const current = generation.current
    const live = () => current === generation.current
    busy.current = true
    setSaving(true)
    setConfirm(null)
    try {
      const result = await executeGroupAction(api, self, change, live)
      if (!live() || !result) return
      if (result.kind === "join") {
        if (result.conversation) {
          open(result.conversation)
        } else {
          navigate("reset")
          Alert.alert("已加入群聊", "请刷新消息列表或已加入的群组，无需重复加入。")
        }
        return
      }
      if (result.kind === "leave" || result.kind === "dissolve") {
        navigate("exit")
      } else if (result.kind === "invite") {
        navigate("invited")
      } else if (result.kind !== "visibility" && result.kind !== "avatar") navigate("member")
      if (result.pending) Alert.alert("已提交", "群资料尚未同步，无需重复操作。")
    } catch (error) {
      if (!live()) return
      const code = (error as { code?: string })?.code
      const reason = error instanceof Error ? error.message : ""
      const message =
        reason === "membership_changed"
          ? "群资料、成员或权限已经变化，请重新核对。"
          : reason === "member_limit"
            ? "群聊总人数不能超过 1000。"
            : code === "offline"
              ? "当前离线，无法操作。"
              : code === "forbidden"
                ? "当前账号没有该权限。"
                : "操作结果未确认，请先核对群资料，不要重复提交。"
      Alert.alert(actionNames[change.type], message)
    } finally {
      busy.current = false
      if (live()) setSaving(false)
    }
  }

  // 失权即刻让所有在途操作失效，不等待本地资料重读。
  useEffect(() => {
    if (!activeGroup) return
    return api.subscribe((event) => {
      if (event.name !== "members.revoked" && event.name !== "group.changed") return
      if (event.data?.groupId !== activeGroup || (event.name === "group.changed" && !event.data.left)) return
      generation.current++
      setSaving(false)
      setConfirm(null)
      navigate("exit")
    })
  }, [activeGroup, api, navigate])
  return { saving, setSaving, busy, confirm, setConfirm, openChat, applyGroupAction }
}

export function useGroupRoster(contacts: Pick<SDKClient["contacts"], "watchGroup">, rosterId?: string) {
  const [roster, setRoster] = useState<DirectoryGroup | null>()
  useEffect(() => {
    if (!rosterId) return
    let live = true
    const stop = contacts.watchGroup(
      rosterId,
      (value) => {
        if (live) setRoster(value?.id === rosterId ? value : null)
      },
      () => {
        if (live) setRoster(null)
      },
    )
    return () => {
      live = false
      stop()
      setRoster(undefined)
    }
  }, [rosterId, contacts])
  return { roster, group: rosterId && roster?.id === rosterId ? roster : undefined }
}
