import { randomUUID } from "node:crypto"
import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import { AuthFailure, isRecord } from "../../shared/auth.ts"
import { fromUser, isRevoked } from "../../../../shared/sdk-display.ts"
import {
  encodeMentions,
  formatMentionText,
  parseMentionTemplate,
} from "../../shared/message-mentions.ts"
import { createMessageActions } from "./chat-actions.ts"
import type { TopicChange } from "./chat-topics.ts"
import type { MediaSource } from "./media-index.ts"
import type { MediaKind } from "../../shared/sdk-media.ts"
import type { ReadRoom, ReadPage } from "../../shared/sdk-chat.ts"
import type {
  ChatDraft,
  DraftProjection,
  OutgoingRow,
  MentionChoice,
  WriteInput,
} from "../../shared/sdk-compose.ts"

type Client = ActiveAccount["client"]
type Editor = ReturnType<Client["drafts"]["bind"]>
type State = ReturnType<Editor["current"]>
type Message = Awaited<ReturnType<Client["messages"]["list"]>>["messages"][number]
export type WriteSource = MediaSource & {
  speech: Client["speech"]
  stickers: Client["stickers"]
  presence: Client["presence"]
  typing: Client["typing"]
  reconnect: Client["reconnect"]
  drafts: Pick<Client["drafts"], "bind">
  messages: Pick<
    Client["messages"],
    | "retry"
    | "get"
    | "send"
    | "forward"
    | "vote"
    | "react"
    | "revoke"
    | "sendFile"
    | "sendImage"
    | "sendVideo"
    | "sendVoice"
    | "sendSticker"
    | "listCloudAttachments"
    | "listAttachments"
    | "listReactionUsers"
  >
  conversations: Pick<
    Client["conversations"],
    "markRead" | "get" | "list" | "pin" | "mute" | "dismiss" | "restore"
  >
  topics: Pick<Client["topics"], "get" | "participate" | "archive" | "create" | "list">
  contacts: Pick<Client["contacts"], "listGroupMembers" | "getUsers" | "getApps">
}
export type WriterAccess = { client: WriteSource; focused: () => boolean }
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const invalid = () => new AuthFailure("invalid_draft", "草稿或引用格式无效，请检查输入")
const stale = () => new AuthFailure("draft_changed", "内容或会话已变化，请核对后再操作")
function content(raw: unknown): ChatDraft {
  if (raw === null) return { text: "", mentions: [], markdown: false, replyTarget: null }
  if (
    !isRecord(raw) ||
    typeof raw.text !== "string" ||
    raw.text.length > 100000 ||
    typeof raw.markdown !== "boolean" ||
    !Array.isArray(raw.mentions) ||
    raw.mentions.length > 500
  )
    throw invalid()
  const text = raw.text
  let end = 0
  const mentions: ChatDraft["mentions"] = raw.mentions.map((item) => {
    if (!isRecord(item)) throw invalid()
    const { id, label, targetType, start, end: to } = item
    if (
      typeof id !== "string" ||
      typeof label !== "string" ||
      !label.trim() ||
      label.length > 300 ||
      !(targetType === "all"
        ? id === "all"
        : (targetType === "app" || targetType === "user") && uuid.test(id)) ||
      typeof start !== "number" ||
      typeof to !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(to) ||
      start < end ||
      to > text.length ||
      text.slice(start, to) !== "@" + label
    )
      throw invalid()
    end = to
    return { id, label, targetType: targetType as MentionChoice["targetType"], start, end: to }
  })
  const reply = raw.replyTarget
  if (reply !== null && (!isRecord(reply) || typeof reply.id !== "string" || !uuid.test(reply.id)))
    throw invalid()
  return {
    text,
    mentions,
    markdown: raw.markdown,
    replyTarget: reply ? { id: reply.id as string } : null,
  }
}

// SDK 冷启动恢复无正文的媒体核对记录时只保留 {text:""}。仅对 SDK 的存储格式做归一化，IPC 仍严格校验。
function storedContent(body: unknown): ChatDraft {
  return content(isRecord(body) && body.text === "" && Object.keys(body).length === 1 ? null : body)
}

// 每个句柄只服务当前窗口和查询。编辑权限跟随会话，已读和待发重试只属于最新页。
export function createChatWriter(
  { client, focused }: WriterAccess,
  userId: string,
  getRoom: () => ReadRoom | undefined,
  groupId: string | undefined,
  emit: (draft: DraftProjection) => void,
  rooms: () => ReadonlyMap<string, ReadRoom> = () => new Map(),
  onTopic?: TopicChange,
) {
  const cid = getRoom()!.id
  let lifetime = new AbortController()
  let closed = false
  let page: ReadPage | undefined
  let latestPage = false
  let editor: Editor | undefined, stop: (() => void) | undefined
  let snapshot: State | undefined,
    snapshotId = "",
    reviewId = "",
    editSeq = 0
  const retrying = new Set<number>()
  let names = new Map<string, MentionChoice>()
  let memberRevision = 0,
    membersRevoked = false
  const live = () => !closed && getRoom()?.id === cid
  const actions = createMessageActions({
    onTopic,
    client,
    userId,
    rooms,
    room: () => (live() ? getRoom() : undefined),
    page: () => page,
    label: (id) => names.get(id)?.label,
    editor(token) {
      const handle = writable()
      if (!token || token !== snapshotId || snapshot?.pendingReview || snapshot?.submittingDraft)
        throw stale()
      return handle
    },
  })
  function writable() {
    if (!live() || !getRoom()?.canSend || !editor || !snapshot || snapshot.loading) throw stale()
    return editor
  }
  function project(state: State) {
    if (!live()) return
    if (
      !snapshot ||
      snapshot.body !== state.body ||
      snapshot.submittingDraft !== state.submittingDraft ||
      snapshot.pendingReview !== state.pendingReview
    )
      snapshotId = randomUUID()
    if (state.pendingReview !== snapshot?.pendingReview)
      reviewId = state.pendingReview ? randomUUID() : ""
    snapshot = state
    const review = state.pendingReview
    emit({
      snapshotId,
      editSeq,
      content: storedContent(state.body),
      loading: state.loading,
      submitting: !!state.submittingDraft,
      preserveText: !!state.submittingDraft && state.submittingDraft.kind !== "text",
      saving: state.saving || state.dirty,
      warning: state.error ? "草稿未保存，请检查本地存储或重新打开会话" : undefined,
      review: review
        ? {
            id: reviewId,
            text:
              review.kind === "text"
                ? storedContent(review.body).text
                : "请检查刚才提交的附件或富消息；原文字草稿仍会保留。",
            kind: review.kind,
          }
        : undefined,
    })
  }
  function attach() {
    if (editor || !live() || !getRoom()?.canSend) return
    editor = client.drafts.bind(cid)
    stop = editor.watch(project)
    void editor.ready.catch(() => {
      if (live())
        emit({
          snapshotId: "",
          editSeq,
          content: content(null),
          loading: true,
          saving: false,
          submitting: false,
          warning: "无法读取草稿，请重新进入会话",
        })
    })
  }
  function display(item: Message): OutgoingRow[] {
    if (
      item.sendStatus === "sent" ||
      item.conversationId !== cid ||
      item.conversation_id !== cid ||
      isRevoked(item) ||
      !fromUser(item, userId) ||
      !Number.isSafeInteger(item.localId) ||
      item.localId <= 0 ||
      !item.clientMessageId
    )
      return []
    const body = item.parsedBody
    const summary =
      body?.type === "sticker"
        ? "[表情]"
        : body?.type === "choice"
          ? "[投票] " + body.content
          : body?.type === "chart"
            ? "[图表] " + body.title
            : body?.type === "entity_card"
              ? "[名片]"
              : body?.type === "file"
                ? "[文件] " + body.name
                : body?.type === "image"
                  ? "[图片]"
                  : body?.type === "video"
                    ? "[视频]"
                    : body?.type === "voice"
                      ? "[语音]"
                      : null
    if (!summary && body?.type !== "text" && body?.type !== "markdown") return []
    return [
      {
        localId: item.localId,
        stickerId: body?.type === "sticker" ? body.stickerId : undefined,
        clientMessageId: item.clientMessageId,
        time: item.localCreatedAt,
        status: item.sendStatus,
        text:
          summary ??
          formatMentionText(
            body?.type === "text" || body?.type === "markdown" ? body.content : "",
            (t) => names.get(t.id)?.label,
          ),
      },
    ]
  }
  function invalidateMembers(event: Parameters<Parameters<Client["subscribe"]>[0]>[0]) {
    if (!groupId || !live()) return false
    switch (event.name) {
      case "members.revoked":
      case "group.changed":
        if (event.data.groupId !== groupId) return false
        membersRevoked = event.name === "members.revoked" || event.data.left
        break
      case "profiles.invalidated":
        if (event.data.id !== groupId || (event.data.scope ?? event.data.type + "s") !== "groups")
          return false
        break
      case "profiles.changed":
        if (
          event.data.kind !== "groups" ||
          !(event.data.ids.includes(groupId) || event.data.removed.includes(groupId))
        )
          return false
        membersRevoked = event.data.removed.includes(groupId)
        break
      case "contacts.changed":
        if (!event.data.groups.includes(groupId)) return false
        break
      case "connection.changed":
        if (event.data !== "ready") return false
        break
      default:
        return false
    }
    memberRevision++
    names.clear()
    return true
  }
  async function members(): Promise<MentionChoice[]> {
    writable()
    if (!groupId || membersRevoked) return []
    const revision = ++memberRevision
    let rows: Awaited<ReturnType<WriteSource["contacts"]["listGroupMembers"]>>
    try {
      rows = await client.contacts.listGroupMembers(groupId)
    } catch (error) {
      if (revision !== memberRevision) return []
      names.clear()
      const code = (error as { code?: string }).code
      if (code === "not_joined" || code === "group_unavailable") return []
      if (code !== "offline") throw error
      rows = []
    }
    writable()
    if (revision !== memberRevision) return []
    // 只从这次的完整快照生成白名单，不能把旧成员或迟到的名单合并回来。
    const next = new Map<string, MentionChoice>()
    next.set("all", { id: "all", targetType: "all", label: "所有人" })
    for (const member of rows) {
      const label = (member.type === "user" && member.nickname?.trim()) || member.name.trim()
      if (label && member.id !== userId && uuid.test(member.id))
        next.set(member.id, { id: member.id, targetType: member.type, label })
    }
    names = next
    return [...next.values()]
  }
  let reading: number | undefined
  return {
    ...actions.commands,
    selection() {
      writable()
      return lifetime.signal
    },
    cancelSelections() {
      lifetime.abort()
      lifetime = new AbortController()
    },
    async sendSticker(key: string, stickerId: string, check: () => void) {
      const handle = writable()
      if (!key || key !== snapshotId || snapshot?.pendingReview || snapshot?.submittingDraft)
        throw stale()
      await handle.sendOther("media", () => {
        check()
        return client.messages.sendSticker({ conversationId: cid, stickerId })
      })
      return null
    },
    async sendMedia(
      snapshotKey: string,
      input: {
        kind: MediaKind
        source: string
        name: string
        contentType: string
        durationMs?: number
        caption?: string
      },
      check: () => Promise<void>,
    ) {
      const handle = writable()
      if (
        !snapshotKey ||
        snapshotId !== snapshotKey ||
        snapshot?.pendingReview ||
        snapshot?.submittingDraft
      )
        throw stale()
      const reply = storedContent(snapshot!.body).replyTarget?.id
      if (reply) {
        const original = await client.messages.get(reply)
        if (
          !original ||
          original.id !== reply ||
          original.conversationId !== cid ||
          original.conversation_id !== cid ||
          original.sendStatus !== "sent" ||
          isRevoked(original) ||
          original.seq < (getRoom()?.floor ?? Infinity)
        )
          throw stale()
      }
      const mentioned = parseMentionTemplate(input.caption ?? "", () => undefined).filter(
        (part) => part.type === "mention",
      )
      if (mentioned.length) {
        await members()
        if (mentioned.some((part) => names.get(part.id)?.targetType !== part.targetType))
          throw new AuthFailure("mention_unavailable", "无法确认被提及的群成员，请检查附件说明")
      }
      if (writable() !== handle || snapshotId !== snapshotKey) throw stale()
      await handle.sendOther("media", async () => {
        await check()
        if (writable() !== handle) throw stale()
        if (mentioned.some((part) => names.get(part.id)?.targetType !== part.targetType))
          throw stale()
        const { kind, ...fields } = input
        const data = { ...fields, conversationId: cid, replyToMessageId: reply }
        if (kind === "file") return client.messages.sendFile(data)
        if (kind === "image") return client.messages.sendImage(data)
        if (kind === "video") return client.messages.sendVideo(data)
        return client.messages.sendVoice({ ...data, durationMs: input.durationMs! })
      })
      // 附件只消费随本次发送的引用，不能把受理后的收尾问题误报为发送失败。
      if (reply && live()) {
        try {
          const draft = storedContent(handle.current().body)
          if (draft.replyTarget?.id === reply)
            handle.update(draft.text || draft.markdown ? { ...draft, replyTarget: null } : null)
        } catch {
          /* 账号关闭时 SDK 会统一收尾。 */
        }
      }
      return null
    },
    attach,
    // 只把本页可见消息设为引用，不覆盖草稿的其他内容。
    quote({ messageId, snapshotId: key }: WriteInput<"quote">) {
      const handle = writable()
      if (!key || key !== snapshotId || snapshot?.pendingReview || snapshot?.submittingDraft)
        throw stale()
      if (
        !uuid.test(messageId) ||
        !page?.messages.some(
          (m) =>
            m.id === messageId &&
            m.details &&
            m.kind !== "revoked" &&
            m.seq >= (getRoom()?.floor ?? Infinity),
        )
      )
        throw invalid()
      handle.update({ ...storedContent(handle.current().body), replyTarget: { id: messageId } })
      return null
    },
    label(id: string) {
      return names.get(id)?.label
    },
    update(value: ReadPage, rows: Message[], latest = true) {
      if (!live()) return
      page = value
      latestPage = latest
      actions.update(rows)
      if (!latest) return
      const keys = new Set(
        rows
          .filter((m) => m.sendStatus === "sent")
          .map((m) => m.clientMessageId)
          .filter(Boolean),
      )
      const drafts = rows.flatMap(display).filter((row) => !keys.has(row.clientMessageId))
      value.outbox = [...new Map(drafts.map((row) => [row.clientMessageId, row])).values()]
      for (const local of retrying)
        if (!value.outbox.some((row) => row.localId === local && row.status === "failed"))
          retrying.delete(local)
    },
    edit({ editSeq: seq, content: raw }: WriteInput<"edit">) {
      const handle = writable()
      if (!Number.isSafeInteger(seq) || seq <= editSeq) throw stale()
      const next = content(raw)
      const previous = storedContent(snapshot!.body)
      if (
        next.replyTarget &&
        next.replyTarget.id !== previous.replyTarget?.id &&
        !page?.messages.some((m) => m.id === next.replyTarget?.id && m.kind !== "revoked")
      )
        throw invalid()
      for (const mention of next.mentions) {
        const known = names.get(mention.id)
        if (
          !groupId ||
          !(
            (known?.targetType === mention.targetType && known.label === mention.label) ||
            previous.mentions.some(
              (m) =>
                m.id === mention.id &&
                m.targetType === mention.targetType &&
                m.label === mention.label,
            )
          )
        )
          throw invalid()
      }
      const prior = editSeq
      editSeq = seq
      try {
        handle.update(next.text || next.replyTarget || next.markdown ? next : null)
      } catch (error) {
        editSeq = prior
        throw error
      }
      return snapshotId
    },
    async submit(input: WriteInput<"submit">) {
      const handle = writable()
      const captured = snapshot!
      if (
        !input.snapshotId ||
        snapshotId !== input.snapshotId ||
        input.editSeq !== editSeq ||
        captured.submittingDraft ||
        captured.pendingReview
      )
        throw stale()
      const draft = storedContent(captured.body)
      const reply = draft.replyTarget?.id
      if (reply) {
        const target = await client.messages.get(reply)
        if (
          !target ||
          target.sendStatus !== "sent" ||
          target.id !== reply ||
          target.conversationId !== cid ||
          target.conversation_id !== cid ||
          target.seq < (getRoom()?.floor ?? Infinity) ||
          isRevoked(target)
        )
          throw new AuthFailure("message_unavailable", "引用的消息不可用，请取消引用后再发送")
      }
      // 旧草稿仍可编辑，但已离群的对象不能借其历史提及直接送出。
      if (draft.mentions.length) {
        await members()
        if (draft.mentions.some((m) => names.get(m.id)?.targetType !== m.targetType))
          throw new AuthFailure(
            "mention_unavailable",
            "无法确认被提及的群成员，请检查名单或移除提及后再发送",
          )
      }
      if (writable() !== handle || snapshotId !== input.snapshotId || input.editSeq !== editSeq)
        throw stale()
      await handle.send(
        captured,
        (body) => {
          const current = content(body)
          const message = encodeMentions(current.text, current.mentions).trim()
          if (!message || message.length > 100000) throw invalid()
          return { type: current.markdown ? "markdown" : "text", content: message }
        },
        reply,
      )
      return null
    },
    async resolve(input: WriteInput<"resolve">) {
      const handle = writable()
      if (
        !snapshot?.pendingReview ||
        !reviewId ||
        reviewId !== input.reviewId ||
        typeof input.restore !== "boolean"
      )
        throw stale()
      await handle.resolveReview(snapshot.pendingReview, input.restore)
      return null
    },
    async flush() {
      if (live() && editor) await editor.flush()
      return null
    },
    async retry(input: WriteInput<"retry">) {
      if (!latestPage) throw stale()
      writable()
      const row = page?.outbox?.find(
        (m) =>
          m.status === "failed" &&
          m.localId === input.localId &&
          m.clientMessageId === input.clientMessageId,
      )
      if (!row || retrying.has(row.localId)) throw stale()
      retrying.add(row.localId)
      try {
        await client.messages.retry(row.localId)
      } finally {
        retrying.delete(row.localId)
      }
      // 即使确认事件还没有到达，也不能用同一份失败显示再次提交。
      if (page?.outbox?.includes(row))
        page = { ...page, outbox: page.outbox.filter((item) => item !== row) }
      return null
    },
    async read(input: WriteInput<"read">) {
      const card = getRoom(),
        last = page?.messages.at(-1)
      if (
        !live() ||
        !latestPage ||
        !card?.canRead ||
        !focused() ||
        page?.gap ||
        page?.after ||
        !last ||
        last.seq !== input.seq ||
        last.seq !== card.lastSeq ||
        last.seq <= card.lastRead ||
        reading === last.seq
      )
        return null
      reading = last.seq
      try {
        await client.conversations.markRead(cid, last.seq)
      } finally {
        if (reading === last.seq) reading = undefined
      }
      return null
    },
    members,
    invalidateMembers,
    close() {
      closed = true
      lifetime.abort()
      stop?.()
      names.clear()
      void editor?.close().catch(() => console.warn("离开时草稿写入未完成"))
    },
  }
}
