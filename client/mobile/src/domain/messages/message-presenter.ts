import { uiAttachmentIds, uiContents, uiPublicText } from "@/core/ui-message"
import type {
  ClientContacts,
  ClientConversation,
  ClientMessage,
  ClientMessageBody,
  ClientMessageChoiceState,
  ClientMessageReaction,
  ClientTopicSourceMessage,
  ClientUser,
} from "@/core/models"
import type { AttachmentResourceReference } from "@/core/resource-models"
import { getContactDisplayName } from "@/domain/contacts/contact-display"
import type { EntityReference } from "@/domain/entities/entity-profile"
import {
  formatMentionTemplateText,
  type MessageMentionLabelResolver,
} from "@/domain/messages/message-mentions"

export {
  formatMentionTemplateText,
  type MessageMentionLabelResolver,
} from "@/domain/messages/message-mentions"

export function collectMessageUserIds(messages: ClientMessage[]) {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.sender.type === "user") ids.add(message.sender.id)
    if (message.replyTo?.sender.type === "user") {
      ids.add(message.replyTo.sender.id)
    }
    for (const reaction of message.reactions) {
      for (const user of reaction.users) {
        if (user.type !== "app") ids.add(user.id)
      }
    }
    for (const reply of message.topic?.recentReplies ?? []) {
      if (reply.sender.type === "user") ids.add(reply.sender.id)
    }
  }
  return Array.from(ids)
}

export type PresentedMessage = {
  uiChoice?: import("@/core/ui-message").UIChoiceView
  author: string
  avatar: string
  body: ClientMessageBody
  canRevoke: boolean
  choice?: ClientMessageChoiceState
  createdAt: string
  delegatedByName: string
  id: string
  reactions: ClientMessageReaction[]
  replyTo?: {
    id: string
    author: string
    summary: string
  }
  role: "me" | "other" | "system"
  sender: EntityReference | null
  topic?: {
    archived: boolean
    conversationId: string
    recentReplies: {
      sender: { type: "user" | "app"; id: string }
      author: string
      avatar: string
      id: string
      summary: string
      time: string
    }[]
  }
  virtualType?: "topic_source"
}

// Record viewers have local row identities and ordering, without IM sequence numbers.
export type MessageResourceSource = Pick<ClientMessage, "id" | "body"> & { seq?: number }

const messageTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  hour12: false,
  minute: "2-digit",
})

type PresentationContext = {
  contacts: ClientContacts
  conversation: ClientConversation
  currentUser: ClientUser
  resolveMentionLabel: MessageMentionLabelResolver
}

export function buildPresentedMessages(input: PresentationContext & { messages: ClientMessage[] }) {
  return presentMessages(input, input.messages)
}

type PresentationCache = WeakMap<ClientMessage, { reply?: ClientMessage; row: PresentedMessage }>

// 收藏表情的名称是用户提供的纯文本，不能把名称里的占位符展开为提及。
function formatSnapshotSummary(summary: string, resolve: MessageMentionLabelResolver) {
  return summary.startsWith("[表情]") ? summary : formatMentionTemplateText(summary, resolve)
}

// 每个会话和资料快照独占一个弱缓存。引用的原消息可能在后续翻页才出现，或被撤回。
export function createHistoryPresenter(context: PresentationContext) {
  const cache: PresentationCache = new WeakMap()
  return (messages: ClientMessage[]) => presentMessages(context, messages, cache)
}

function presentMessages(
  { contacts, conversation, currentUser, resolveMentionLabel }: PresentationContext,
  messages: ClientMessage[],
  cache?: PresentationCache
): PresentedMessage[] {
  const usersById = new Map(
    contacts.users.map((user) => [user.id.toLowerCase(), user] as const)
  )
  const appsById = new Map(
    contacts.apps.map((app) => [app.id.toLowerCase(), app] as const)
  )
  const messagesById = new Map(messages.map((message) => [message.id, message]))
  const selfId = currentUser.id.toLowerCase()
  const selfName = currentUser.nickname?.trim() || currentUser.name?.trim()

  return messages.map((message) => {
    const replyMessage = message.replyToMessageId
      ? messagesById.get(message.replyToMessageId)
      : undefined
    const previous = cache?.get(message)
    if (previous && previous.reply === replyMessage) return previous.row
    const role =
      message.body.type === "system_event" || message.sender.type === "system"
        ? "system"
        : message.sender.type === "user" && message.sender.id === currentUser.id
          ? "me"
          : "other"
    const row: PresentedMessage = {
      author: getMessageAuthor(
        message,
        conversation,
        currentUser,
        usersById,
        appsById
      ),
      avatar: getMessageAvatar(
        message,
        conversation,
        currentUser,
        usersById,
        appsById
      ),
      body: message.body,
      canRevoke:
        message.virtualType !== "topic_source" &&
        canRevokeMessage(message, conversation, currentUser.id),
      choice: message.choice,
      uiChoice: message.uiChoice,
      createdAt: message.createdAt,
      delegatedByName: message.delegatedBy?.name ?? "",
      id: message.id,
      reactions: message.reactions.map((reaction) => {
        let includesSelf = false
        const users = reaction.users.map((user) => {
          if (user.type === "app") {
            const name = appsById.get(user.id.toLowerCase())?.name.trim()
            return name ? { ...user, name } : user
          }
          // 当前账号不在批量通讯录查询里，直接用本次会话的用户资料。
          if (user.id.toLowerCase() === selfId) {
            includesSelf = true
            return { ...user, name: selfName || user.name?.trim() || "我" }
          }
          const profile = usersById.get(user.id.toLowerCase())
          const name = profile?.nickname.trim() || profile?.name.trim()
          return name ? { ...user, name } : user
        })
        if (reaction.reactedByMe && !includesSelf && users.length < reaction.count) {
          users.unshift({ id: currentUser.id, name: selfName || "我" })
        }
        return { ...reaction, users }
      }),
      replyTo: message.replyTo
        ? {
            id: message.replyTo.id,
            author: getReplyAuthor(
              message.replyTo.sender,
              conversation,
              currentUser,
              usersById,
              appsById
            ),
            summary: formatSnapshotSummary(message.replyTo.summary, resolveMentionLabel),
          }
        : replyMessage
          ? {
              id: replyMessage.id,
              author: getMessageAuthor(
                replyMessage,
                conversation,
                currentUser,
                usersById,
                appsById
              ),
              summary: formatClientMessageBodySummary(
                replyMessage.body,
                resolveMentionLabel
              ),
            }
          : undefined,
      role,
      sender:
        message.sender.type === "system"
          ? null
          : { id: message.sender.id, type: message.sender.type },
      topic: message.topic
        ? {
            archived: message.topic.archived,
            conversationId: message.topic.conversationId,
            recentReplies: message.topic.recentReplies.map((reply) => ({
              sender: reply.sender,
              author: getTopicReplyAuthor(
                reply.sender,
                conversation,
                currentUser,
                usersById,
                appsById
              ),
              avatar: getTopicReplyAvatar(
                reply.sender,
                conversation,
                currentUser,
                usersById,
                appsById
              ),
              id: reply.id,
              summary: formatSnapshotSummary(reply.summary, resolveMentionLabel),
              time: formatMessageTime(reply.createdAt),
            })),
          }
        : undefined,
      virtualType: message.virtualType,
    }
    cache?.set(message, { reply: replyMessage, row })
    return row
  })
}

export function buildPresentedTopicSourceMessage({
  contacts,
  currentUser,
  fallbackSender,
  resolveMentionLabel,
  sourceMessage,
}: {
  contacts: ClientContacts
  currentUser: ClientUser
  fallbackSender?: ClientTopicSourceMessage["sender"]
  resolveMentionLabel: MessageMentionLabelResolver
  sourceMessage: ClientTopicSourceMessage
}): PresentedMessage {
  const senderId = sourceMessage.sender.id.toLowerCase()
  const fromCurrentUser =
    sourceMessage.sender.type === "user" &&
    sourceMessage.sender.id === currentUser.id
  const fallback =
    fallbackSender?.id === sourceMessage.sender.id ? fallbackSender : undefined
  const user =
    sourceMessage.sender.type === "user"
      ? contacts.users.find((candidate) => candidate.id.toLowerCase() === senderId)
      : undefined
  const app =
    sourceMessage.sender.type === "app"
      ? contacts.apps.find((candidate) => candidate.id.toLowerCase() === senderId)
      : undefined
  const author = fromCurrentUser
    ? getContactDisplayName(currentUser)
    : user
      ? getContactDisplayName(user)
      : app?.name || fallback?.name || sourceMessage.sender.name ||
        (sourceMessage.sender.type === "app" ? "应用" : "成员")
  const avatar = fromCurrentUser
    ? currentUser.avatar || fallback?.avatar || sourceMessage.sender.avatar
    : user?.avatar ||
      app?.avatar ||
      fallback?.avatar ||
      sourceMessage.sender.avatar

  const replySender = sourceMessage.replyTo?.sender
  const replyUser =
    replySender?.type === "user"
      ? contacts.users.find(
          (candidate) => candidate.id.toLowerCase() === replySender.id.toLowerCase()
        )
      : undefined
  const replyApp =
    replySender?.type === "app"
      ? contacts.apps.find(
          (candidate) => candidate.id.toLowerCase() === replySender.id.toLowerCase()
        )
      : undefined
  const replyAuthor = !replySender
    ? ""
    : replySender.type === "system"
      ? "系统"
      : replySender.type === "user" && replySender.id === currentUser.id
        ? getContactDisplayName(currentUser)
        : replyUser
          ? getContactDisplayName(replyUser)
          : replyApp?.name || replySender.name ||
            (replySender.type === "app" ? "应用" : "成员")

  return {
    author,
    avatar,
    body: sourceMessage.body,
    canRevoke: false,
    createdAt: sourceMessage.createdAt,
    delegatedByName: "",
    id: sourceMessage.id,
    reactions: [],
    replyTo: sourceMessage.replyTo
      ? {
          id: sourceMessage.replyTo.id,
          author: replyAuthor,
          summary: formatSnapshotSummary(sourceMessage.replyTo.summary, resolveMentionLabel),
        }
      : undefined,
    role: fromCurrentUser ? "me" : "other",
    sender: { id: sourceMessage.sender.id, type: sourceMessage.sender.type },
  }
}

function canRevokeMessage(
  message: ClientMessage,
  conversation: ClientConversation,
  currentUserId: string
) {
  if (
    message.sender.type === "system" ||
    message.body.type === "revoked" ||
    message.body.type === "unsupported" ||
    conversation.topic?.archived
  ) {
    return false
  }
  if (message.sender.type === "user" && message.sender.id === currentUserId) {
    return true
  }
  if (
    conversation.type !== "group" &&
    conversation.topic?.parentConversationType !== "group"
  ) {
    return false
  }

  // SDK 的会话卡片不含群成员名单，管理权限以当前账号的同步状态为准。
  if (conversation.canModerateMessages !== undefined) return conversation.canModerateMessages
  const currentMember = conversation.members?.find(
    (member) => member.id === currentUserId
  )
  return currentMember?.role === "owner" || currentMember?.role === "admin"
}

export function createMessageMentionLabelResolver({
  contacts,
  conversation,
  currentUser,
}: {
  contacts: ClientContacts
  conversation?: ClientConversation
  currentUser?: ClientUser
}): MessageMentionLabelResolver {
  const userLabels = new Map(
    contacts.users.map(
      (user) => [user.id.toLowerCase(), getContactDisplayName(user)] as const
    )
  )
  const appLabels = new Map(
    contacts.apps.map((app) => [app.id.toLowerCase(), app.name] as const)
  )
  if (currentUser) userLabels.set(currentUser.id.toLowerCase(), getContactDisplayName(currentUser))

  for (const member of conversation?.members ?? []) {
    const labels = member.type === "app" ? appLabels : userLabels
    if (!labels.has(member.id.toLowerCase())) {
      labels.set(
        member.id.toLowerCase(),
        member.nickname.trim() || member.name.trim()
      )
    }
  }

  return ({ id, type }) => {
    if (type === "all") return "所有人"
    return (type === "app" ? appLabels : userLabels).get(id.toLowerCase())
  }
}

export function formatClientMessageBodySummary(
  body: ClientMessageBody,
  resolveMentionLabel: MessageMentionLabelResolver
): string {
  if (body.type === "ui") return uiPublicText(body)
  if (body.type === "text") {
    return formatMentionTemplateText(body.content, resolveMentionLabel)
  }
  if (body.type === "markdown") {
    return formatMentionTemplateText(
      formatMarkdownAsPlainText(body.content),
      resolveMentionLabel
    )
  }
  if (body.type === "choice") {
    const content =
      body.contentType === "markdown"
        ? formatMarkdownAsPlainText(body.content)
        : body.content
    return `[选择] ${formatMentionTemplateText(content, resolveMentionLabel)}`
  }
  if (body.type === "link") return `[链接] ${body.title || body.url}`
  if (body.type === "card") return `[卡片] ${body.title}`
  if (body.type === "chart") return `[图表] ${body.title}`
  if (body.type === "file") return `[文件] ${body.name}`
  if (body.type === "sticker") return body.summary || "[表情]"
  if (body.type === "image") {
    if (!body.caption) return "[图片]"
    const caption =
      body.captionType === "markdown"
        ? formatMarkdownAsPlainText(body.caption)
        : body.caption
    const summary = formatMentionTemplateText(caption, resolveMentionLabel)
    return summary ? `[图片] ${summary}` : "[图片]"
  }
  if (body.type === "video") {
    if (!body.caption) return "[视频]"
    const caption =
      body.captionType === "markdown"
        ? formatMarkdownAsPlainText(body.caption)
        : body.caption
    const summary = formatMentionTemplateText(caption, resolveMentionLabel)
    return summary ? `[视频] ${summary}` : "[视频]"
  }
  if (body.type === "voice") {
    const summary = `[语音] ${formatVoiceDuration(body.durationMS)}`
    return body.transcript ? `${summary} - ${body.transcript}` : summary
  }
  if (body.type === "forward_bundle") {
    return `[聊天记录] ${body.itemCount} 条`
  }
  if (body.type === "revoked") return "该消息已被撤回"
  if (body.type === "unsupported") return "暂不支持查看该消息"
  if (body.event === "friendship_created") {
    return "你们已成为好友，现在可以开始聊天了"
  }
  if (body.event === "message_revoked") {
    return `${body.actor.displayName} 撤回了一条消息`
  }
  if (body.event === "topic_closed") {
    return `${body.actor.displayName} 已将话题关闭`
  }
  if (body.event === "group_avatar_updated") {
    return `${body.actor.displayName} 修改了群头像`
  }
  if (body.event === "group_visibility_changed") {
    return body.visibility === "public"
      ? `${body.actor.displayName} 将当前群设置为公开群`
      : `${body.actor.displayName} 将当前群设为私有群`
  }
  if (body.event === "group_member_joined") {
    return `${body.actor.displayName} 加入群聊`
  }
  if (body.event === "group_member_left") {
    return `${body.actor.displayName} 已退出群聊`
  }
  if (body.event === "group_member_removed") {
    return `${body.actor.displayName} 已将 ${body.target.displayName} 移出群聊`
  }
  if (body.event === "group_member_role_updated") {
    return body.role === "admin"
      ? `${body.actor.displayName} 将 ${body.target.displayName} 设为管理员`
      : `${body.actor.displayName} 取消了 ${body.target.displayName} 的管理员`
  }
  if (body.event === "group_announcement_updated") {
    return body.announcement
      ? `${body.actor.displayName} 更新了群公告`
      : `${body.actor.displayName} 清空了群公告`
  }
  if (body.event === "group_name_updated") {
    return `${body.actor.displayName} 修改群聊名称为 ${body.name}`
  }
  if (body.event === "group_members_invited") {
    return `${body.inviter.displayName} 邀请 ${body.invitees
      .map((invitee) => invitee.displayName)
      .join("、")} 加入群聊`
  }

  return "系统消息"
}

export function collectMessageResources(
  messages: readonly Pick<ClientMessage, "body">[]
) {
  const resources = new Map<string, AttachmentResourceReference>()

  for (const message of messages) {
    collectBodyResources(message.body, resources)
  }

  return Array.from(resources.values()).sort((left, right) =>
    left.fileId.localeCompare(right.fileId)
  )
}

export function formatMarkdownAsPlainText(content: string) {
  return content
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "").trim()
    )
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .trim()
}

export function formatFileSize(sizeBytes: number) {
  if (sizeBytes < 1_024) return `${sizeBytes} B`
  if (sizeBytes < 1_024 * 1_024) return `${(sizeBytes / 1_024).toFixed(1)} KB`
  if (sizeBytes < 1_024 * 1_024 * 1_024) {
    return `${(sizeBytes / (1_024 * 1_024)).toFixed(1)} MB`
  }
  return `${(sizeBytes / (1_024 * 1_024 * 1_024)).toFixed(1)} GB`
}

export function formatVoiceDuration(durationMs: number) {
  const totalSeconds = Math.max(1, Math.ceil(durationMs / 1_000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

export function getMessageImageFileIds(body: ClientMessageBody): string[] {
  if (body.type === "image") return body.fileId ? [body.fileId] : []
  if (body.type === "ui") return uiContents(body).flatMap(block => block.type === "image" ? [block.file_id] : [])
  return []
}

// Icons use the same attachment lifecycle as images, but are not gallery entries.
export function getMessageImageResourceIds(body: ClientMessageBody): string[] {
  return body.type === "ui" ? uiAttachmentIds(body) : getMessageImageFileIds(body)
}

function collectBodyResources(
  body: ClientMessageBody,
  resources: Map<string, AttachmentResourceReference>
) {
  if (body.type === "ui") {
    for (const fileId of uiAttachmentIds(body)) resources.set(fileId, { fileId, fileName: "image.webp", kind: "image", type: "attachment" })
    return
  }
  if ("fileId" in body && !body.fileId) return
  if (body.type === "file") {
    resources.set(body.fileId, {
      expectedSizeBytes: body.sizeBytes,
      fileId: body.fileId,
      fileName: body.name,
      kind: "file",
      type: "attachment",
    })
  } else if (body.type === "image") {
    resources.set(body.fileId, {
      fileId: body.fileId,
      fileName: "image.webp",
      kind: "image",
      mimeType: "image/webp",
      type: "attachment",
    })
  } else if (body.type === "video") {
    resources.set(body.fileId, {
      expectedSizeBytes: body.sizeBytes,
      fileId: body.fileId,
      fileName: body.name,
      kind: "video",
      mimeType: body.contentType,
      type: "attachment",
    })
  } else if (body.type === "voice") {
    resources.set(body.fileId, {
      expectedSizeBytes: body.sizeBytes,
      fileId: body.fileId,
      fileName: body.contentType === "audio/mp4" ? "voice.m4a" : "voice.webm",
      kind: "voice",
      mimeType: body.contentType,
      type: "attachment",
    })
  }
}

function formatMessageTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : messageTimeFormatter.format(date)
}

const messageTimeMarkerThresholdMs = 60 * 60 * 1_000

export function shouldShowMessageTimeMarker(
  olderCreatedAt: string,
  newerCreatedAt: string
) {
  const olderTime = new Date(olderCreatedAt).getTime()
  const newerTime = new Date(newerCreatedAt).getTime()

  if (Number.isNaN(olderTime) || Number.isNaN(newerTime)) return false
  return newerTime - olderTime > messageTimeMarkerThresholdMs
}

export function formatMessageTimeMarker(value: string, now = new Date()) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""

  const time = `${padMessageTimePart(date.getHours())}:${padMessageTimePart(date.getMinutes())}`
  if (isSameLocalMessageDay(date, now)) return time

  const monthAndDay = `${padMessageTimePart(date.getMonth() + 1)}/${padMessageTimePart(date.getDate())}`
  if (date.getFullYear() === now.getFullYear()) {
    return `${monthAndDay} ${time}`
  }

  return `${date.getFullYear()}/${monthAndDay} ${time}`
}

function isSameLocalMessageDay(date: Date, otherDate: Date) {
  return (
    date.getFullYear() === otherDate.getFullYear() &&
    date.getMonth() === otherDate.getMonth() &&
    date.getDate() === otherDate.getDate()
  )
}

function padMessageTimePart(value: number) {
  return String(value).padStart(2, "0")
}

function getMessageAuthor(
  message: ClientMessage,
  conversation: ClientConversation,
  currentUser: ClientUser,
  usersById: ReadonlyMap<string, ClientContacts["users"][number]>,
  appsById: ReadonlyMap<string, ClientContacts["apps"][number]>
) {
  if (message.sender.type === "system") return "系统"
  if (message.sender.type === "app") {
    return (
      appsById.get(message.sender.id.toLowerCase())?.name ||
      conversation.members?.find((member) => member.id === message.sender.id)?.name ||
      (conversation.type === "app" ? conversation.name : "应用")
    )
  }
  if (message.sender.id === currentUser.id) return getContactDisplayName(currentUser)
  const user = usersById.get(message.sender.id.toLowerCase())
  if (user) return getContactDisplayName(user)
  return conversation.type === "direct" ? conversation.name : "成员"
}

function getMessageAvatar(
  message: ClientMessage,
  conversation: ClientConversation,
  currentUser: ClientUser,
  usersById: ReadonlyMap<string, ClientContacts["users"][number]>,
  appsById: ReadonlyMap<string, ClientContacts["apps"][number]>
) {
  if (message.sender.type === "system") return ""
  if (message.sender.type === "app") {
    return (
      appsById.get(message.sender.id.toLowerCase())?.avatar ||
      conversation.members?.find((member) => member.id === message.sender.id)?.avatar ||
      (conversation.type === "app" ? conversation.avatar : "")
    )
  }
  if (message.sender.id === currentUser.id) return currentUser.avatar
  return (
    usersById.get(message.sender.id.toLowerCase())?.avatar ||
    (conversation.type === "direct" ? conversation.avatar : "")
  )
}

function getReplyAuthor(
  sender: NonNullable<ClientMessage["replyTo"]>["sender"],
  conversation: ClientConversation,
  currentUser: ClientUser,
  usersById: ReadonlyMap<string, ClientContacts["users"][number]>,
  appsById: ReadonlyMap<string, ClientContacts["apps"][number]>
) {
  if (sender.type === "system") return "系统"
  if (sender.type === "app") {
    return sender.name || appsById.get(sender.id.toLowerCase())?.name || "应用"
  }
  if (sender.id === currentUser.id) return getContactDisplayName(currentUser)
  const user = usersById.get(sender.id.toLowerCase())
  return user
    ? getContactDisplayName(user)
    : sender.name || (conversation.type === "direct" ? conversation.name : "成员")
}

function getTopicReplyAuthor(
  sender: NonNullable<ClientMessage["topic"]>["recentReplies"][number]["sender"],
  conversation: ClientConversation,
  currentUser: ClientUser,
  usersById: ReadonlyMap<string, ClientContacts["users"][number]>,
  appsById: ReadonlyMap<string, ClientContacts["apps"][number]>
) {
  if (sender.type === "app") {
    return (
      appsById.get(sender.id.toLowerCase())?.name ||
      conversation.members?.find((member) => member.id === sender.id)?.name ||
      "应用"
    )
  }
  if (sender.id === currentUser.id) return getContactDisplayName(currentUser)
  const user = usersById.get(sender.id.toLowerCase())
  if (user) return getContactDisplayName(user)
  return conversation.type === "direct" ? conversation.name : "成员"
}

function getTopicReplyAvatar(
  sender: NonNullable<ClientMessage["topic"]>["recentReplies"][number]["sender"],
  conversation: ClientConversation,
  currentUser: ClientUser,
  usersById: ReadonlyMap<string, ClientContacts["users"][number]>,
  appsById: ReadonlyMap<string, ClientContacts["apps"][number]>
) {
  if (sender.type === "app") {
    return (
      appsById.get(sender.id.toLowerCase())?.avatar ||
      conversation.members?.find((member) => member.id === sender.id)?.avatar ||
      ""
    )
  }
  if (sender.id === currentUser.id) return currentUser.avatar
  return (
    usersById.get(sender.id.toLowerCase())?.avatar ||
    (conversation.type === "direct" ? conversation.avatar : "")
  )
}
