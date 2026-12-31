import type { ClientConversation } from "@/core/models"
import { uiChoice } from "@/core/ui-message"
import type { PresentedMessage } from "./message-presenter"

export type ConversationGrant = "none" | "limited" | "full"

// 用户授权与服务端发言权限彼此独立。解除禁言不能把“已读与转发”升级为允许发送。
export function conversationPermissions(
  conversation: Pick<ClientConversation, "type" | "topic" | "canSend">,
  grant: ConversationGrant,
  ready: boolean,
) {
  const { type, topic, canSend } = conversation
  const topicReadOnly = type === "topic" && (!topic?.participating || topic.archived)
  const granted = ready && grant !== "none" && !topicReadOnly
  const send = granted && grant === "full" && canSend === true
  const appDirect = type === "app" || topic?.parentConversationType === "app"
  return {
    topicReadOnly,
    read: granted,
    send,
    reply: send,
    retry: send,
    vote: send,
    createTopic: send && type !== "topic",
    revoke: send,
    addReaction: send,
    // 受限授权只覆盖已读、转发和取消自己的回应，不包含收藏写入。
    favorite: send,
    // 服务端允许取消自己的回应，但应用私聊失权后的保留历史不可写。
    removeReaction: granted && (!appDirect || canSend === true),
    // 原会话只需有权读取；目标会话由选择器在提交前另行检查。
    forward: granted,
    copy: ready,
  }
}

export type ConversationPermissions = ReturnType<typeof conversationPermissions>
export type MessageAction = Exclude<
  keyof ConversationPermissions,
  "read" | "send" | "retry" | "topicReadOnly"
>

export function allowsMessageAction(
  permissions: ConversationPermissions,
  action: MessageAction,
  row: Pick<PresentedMessage, "role" | "body" | "canRevoke" | "virtualType" | "topic">,
) {
  if (
    !permissions[action] ||
    row.role === "system" ||
    row.virtualType ||
    row.body.type === "revoked" ||
    row.body.type === "unsupported"
  )
    return false
  switch (action) {
    case "addReaction":
    case "removeReaction":
      return row.body.type !== "sticker" && row.body.type !== "forward_bundle"
    case "copy":
      return row.body.type === "text" || row.body.type === "markdown" || row.body.type === "ui"
    case "favorite":
      return row.body.type === "sticker" && !!row.body.stickerId.trim()
    case "revoke":
      return row.canRevoke
    case "createTopic":
      return !row.topic
    case "vote":
      return row.body.type === "choice" || (row.body.type === "ui" && !!uiChoice(row.body))
    default:
      return true
  }
}
