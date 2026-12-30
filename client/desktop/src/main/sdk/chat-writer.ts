import { randomUUID } from "node:crypto"
import type { ActiveAccount, desktopResources } from "@magicchat/client-sdk/desktop"
import { chatBytes, needsChatImageConversion } from "../../../../shared/sticker-image-processing.ts"
import { detectImageContentType } from "../message-files/selection-policy.ts"
import { withUpload } from "./directory.ts"
import { AuthFailure, isRecord } from "../../shared/auth.ts"
import { participantName } from "../../shared/participant-name.ts"
import { fromUser, isRevoked } from "../../../../shared/sdk-display.ts"
import {
  builtinAssistantAppId,
  builtinAssistantDefaultName,
  encodeMentions,
  messageLengthError,
  formatMentionText,
  parseMentionTemplate,
} from "../../shared/message-mentions.ts"
import { createMessageActions } from "./chat-actions.ts"
import { draftLink, richBody } from "./chat-bodies.ts"
import type { TopicChange } from "./chat-topics.ts"
import type { MediaSource } from "./media-index.ts"
import type { MediaKind } from "../../shared/sdk-media.ts"
import type { ReadRoom, ReadPage } from "../../shared/sdk-chat.ts"
import type {
  ChatDraft,
  DraftProjection,
  OutgoingRow,
  MentionChoice,
  MentionMember,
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
    | "retryImage"
    | "deleteFailed"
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
type ImageRetry = {
  resources: typeof desktopResources
  encode: (bytes: Buffer, mime: string) => Promise<ArrayBuffer>
}

async function prepareRetryImage(
  client: WriteSource,
  localId: number,
  signal: AbortSignal,
  image: ImageRetry,
) {
  const handle = await client.attachments.acquire({ type: "pending", localId }, { signal })
  try {
    if (!handle.sizeBytes || handle.sizeBytes > chatBytes) throw invalid()
    const { stream } = await image.resources.openStream(handle, { signal })
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const mime = detectImageContentType(bytes)
    if (!mime || bytes.length !== handle.sizeBytes) throw new Error("图片内容不完整")
    if (!needsChatImageConversion(bytes)) return null
    signal.throwIfAborted()
    const output = await image.encode(bytes, mime)
    const webp = new Uint8Array(output)
    if (detectImageContentType(webp) !== "image/webp" || needsChatImageConversion(webp))
      throw invalid()
    return output
  } catch {
    throw new AuthFailure("invalid_image", "无法处理旧图片，请另存原件后重新选择")
  } finally {
    await handle.release().catch(() => {})
  }
}

function failureReason(code: string | undefined, image: boolean) {
  switch (code) {
    case "invalid_request":
      return image
        ? "图片或说明不符合要求，请重新选择图片并检查引用"
        : "消息内容或引用无效，请检查后重新发送"
    case "request_too_large":
    case "invalid_size":
      return "消息或附件过大，请缩小后再发送"
    case "unauthorized":
      return "登录已过期，请重新登录"
    case "direct_message_unavailable":
    case "conversation_unavailable":
    case "forbidden":
      return "当前会话不可发送，请检查发言权限"
    case "not_found":
    case "message_unavailable":
      return "会话或引用的消息已不可用"
    case "attachment_unavailable":
    case "size_mismatch":
      return "附件不可用，请重新选择"
    case "rate_limited":
      return "发送过于频繁，请稍后重试"
    case "network":
    case "timeout":
    case "offline":
      return "网络异常，未确认送达，请先核对记录"
    case "storage":
      return "本地存储异常，请检查可用空间"
    case "bad_receipt":
    case "bad_response":
      return "回执异常，未确认送达，请先核对记录"
    default:
      return "发送失败，请核对记录后重试"
  }
}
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

// 每个句柄只服务当前窗口和查询。已读跟随会话，待发重试只属于最新页。
export function createChatWriter(
  { client }: WriterAccess,
  userId: string,
  getRoom: () => ReadRoom | undefined,
  groupId: string | undefined,
  emit: (draft: DraftProjection) => void,
  rooms: () => ReadonlyMap<string, ReadRoom> = () => new Map(),
  onTopic?: TopicChange,
  onOutbox?: (rows: OutgoingRow[]) => void,
  memberAvatars?: (choices: MentionChoice[]) => MentionMember[],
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
  const operating = new Set<number>()
  const unpreparedImages = new Set<number>()
  // 只衔接本地提交到 SDK 窗口回读之间的间隔，不持有重试权限。
  let submitting: OutgoingRow | undefined
  const queued = new Map<string, OutgoingRow>()
  function outbox() {
    if (!latestPage || !page) return undefined
    return [...(page.outbox ?? []), ...queued.values(), ...(submitting ? [submitting] : [])]
  }
  function publishOutbox() {
    const rows = outbox()
    if (live() && rows) onOutbox?.(rows)
  }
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
    editor: checkedEditor,
    sendOther,
  })
  function checkedEditor(token: string) {
    const handle = writable()
    if (!token || token !== snapshotId || snapshot?.pendingReview || snapshot?.submittingDraft)
      throw stale()
    return handle
  }
  async function verifyReply(reply: string) {
    const target = await client.messages.get(reply)
    if (
      !target ||
      target.sendStatus !== "sent" ||
      target.id !== reply ||
      target.conversationId !== cid ||
      target.conversation_id !== cid ||
      !Number.isSafeInteger(target.seq) ||
      target.seq < Math.max(1, getRoom()?.floor ?? Infinity) ||
      target.virtual_type ||
      isRevoked(target)
    )
      throw new AuthFailure("message_unavailable", "引用的消息不可用，请取消引用后再发送")
  }
  // 非正文消息共享 SDK 的核对标记，入队后只消费本次引用，不清空文字、提及或下一份草稿。
  async function sendOther(key: string, dispatch: (reply?: string) => Promise<Message>) {
    const handle = checkedEditor(key)
    const body = snapshot!.body
    const reply = storedContent(body).replyTarget?.id
    await handle.sendOther("media", async () => {
      if (reply) await verifyReply(reply)
      if (writable() !== handle || snapshot?.body !== body) throw stale()
      return dispatch(reply)
    })
    if (reply && live()) {
      try {
        const draft = storedContent(handle.current().body)
        if (draft.replyTarget?.id === reply)
          handle.update(draft.text || draft.markdown ? { ...draft, replyTarget: null } : null)
      } catch {
        // 账号关闭时 SDK 统一收尾，不能把已经受理的消息误报为发送失败。
      }
    }
  }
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
    const row: OutgoingRow = {
      localId: item.localId,
      clientMessageId: item.clientMessageId,
      time: item.localCreatedAt,
      status: item.sendStatus,
      text: "",
    }
    if (item.sendStatus === "failed") row.reason = failureReason(item.error, body?.type === "image")
    switch (body?.type) {
      case "text":
      case "markdown":
        row.text = formatMentionText(body.content, (t) => names.get(t.id)?.label)
        if (body.type === "markdown") row.markdown = body.content
        break
      case "link":
      case "card":
      case "chart":
      case "choice":
        row.rich = richBody(body)
        if (body.type === "choice") row.text = "[投票] " + body.content
        else if (body.type === "link") row.text = row.rich ? body.url : "[链接]"
        else row.text = body.title
        break
      case "entity_card": {
        // 服务端受理前没有权威标题、说明和跳转地址，不凭实体 ID 构造可点击名片。
        const label = {
          user: "联系人名片",
          app: "应用名片",
          group: "群聊名片",
          project: "项目卡片",
          task: "任务卡片",
        }[body.entityType]
        row.text = label
        row.rich = { type: "card", title: label, description: "", url: "" }
        break
      }
      case "sticker":
        row.stickerId = body.stickerId
        row.text = "[表情]"
        break
      case "file":
        row.text = "[文件] " + body.name
        break
      case "image":
      case "video":
      case "voice":
        row.text = { image: "[图片]", video: "[视频]", voice: "[语音]" }[body.type]
        break
      default:
        return []
    }
    return [row]
  }
  function clearMembers() {
    memberRevision++
    names.clear()
    memberAvatars?.([])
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
    clearMembers()
    return true
  }
  async function members(): Promise<MentionMember[]> {
    writable()
    if (membersRevoked) return []
    if (!groupId) {
      // 私聊、应用会话及其话题只允许提及内置助手。身份固定，名称跟随服务端。
      const assistant = Array.from(rooms().values()).find((r) => r.kind === "app" && r.builtin)
      const label =
        participantName(builtinAssistantAppId, assistant?.title) ?? builtinAssistantDefaultName
      const choice: MentionChoice = { id: builtinAssistantAppId, targetType: "app", label }
      names = new Map([[choice.id, choice]])
      return memberAvatars?.([choice]) ?? [choice]
    }
    const revision = ++memberRevision
    let rows: Awaited<ReturnType<WriteSource["contacts"]["listGroupMembers"]>>
    try {
      rows = await client.contacts.listGroupMembers(groupId)
    } catch (error) {
      if (revision !== memberRevision) return []
      names.clear()
      memberAvatars?.([])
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
    const choices = [...next.values()]
    return memberAvatars?.(choices) ?? choices
  }
  async function changeFailed(input: WriteInput<"retry">, remove: boolean, image?: ImageRetry) {
    if (!latestPage || input.conversationId !== cid) throw stale()
    writable()
    const row = page?.outbox?.find(
      (m) =>
        m.status === "failed" &&
        m.localId === input.localId &&
        m.clientMessageId === input.clientMessageId,
    )
    if (!row || operating.has(row.localId)) throw stale()
    operating.add(row.localId)
    try {
      if (remove) {
        if (!client.messages.deleteFailed)
          throw new AuthFailure("unsupported", "请更新客户端后再删除失败消息")
        await client.messages.deleteFailed({
          conversationId: cid,
          localId: row.localId,
          clientMessageId: row.clientMessageId,
        })
      } else if (unpreparedImages.has(row.localId)) {
        if (!image) throw stale()
        const signal = lifetime.signal
        const check = () => {
          writable()
          if (
            signal.aborted ||
            !latestPage ||
            !page?.outbox?.some(
              (item) =>
                item.status === "failed" &&
                item.localId === row.localId &&
                item.clientMessageId === row.clientMessageId,
            )
          )
            throw stale()
        }
        const bytes = await prepareRetryImage(client, row.localId, signal, image)
        check()
        if (bytes) {
          const retry = client.messages.retryImage
          if (!retry) throw new AuthFailure("unsupported", "请更新客户端后再重试图片")
          await withUpload(bytes, (source) => {
            check()
            return retry({
              conversationId: cid,
              localId: row.localId,
              clientMessageId: row.clientMessageId,
              source,
            })
          })
        } else await client.messages.retry(row.localId)
      } else await client.messages.retry(row.localId)
      if (page?.outbox?.includes(row)) {
        page = { ...page, outbox: page.outbox.filter((item) => item !== row) }
        if (remove) publishOutbox()
      }
      return null
    } finally {
      operating.delete(row.localId)
    }
  }
  let reading: number | undefined
  return {
    ...actions.commands,
    selection() {
      writable()
      return lifetime.signal
    },
    cancelSelections() {
      clearMembers()
      lifetime.abort()
      lifetime = new AbortController()
    },
    async sendSticker(key: string, stickerId: string, check: () => void) {
      await sendOther(key, (replyToMessageId) => {
        check()
        return client.messages.sendSticker({ conversationId: cid, stickerId, replyToMessageId })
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
      const handle = checkedEditor(snapshotKey)
      const lengthError = messageLengthError(input.caption ?? "")
      if (lengthError) throw new AuthFailure("invalid_caption", lengthError)
      const mentioned = parseMentionTemplate(input.caption ?? "", () => undefined).filter(
        (part) => part.type === "mention",
      )
      if (mentioned.length) {
        await members()
        if (mentioned.some((part) => names.get(part.id)?.targetType !== part.targetType))
          throw new AuthFailure("mention_unavailable", "无法确认被提及的对象，请检查附件说明")
      }
      await sendOther(snapshotKey, async (reply) => {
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
    outbox,
    onQueued(item: Message) {
      if (
        !live() ||
        !latestPage ||
        !submitting ||
        item.sendStatus !== "pending" ||
        !item.draftConsumed ||
        snapshot?.submittingDraft?.kind !== "text"
      )
        return
      const [row] = display(item)
      if (!row) return
      submitting = undefined
      queued.set(row.clientMessageId, row)
      // 窗口重读时再替换气泡，不为一次身份切换额外重绘整个消息列表。
    },
    update(value: ReadPage, rows: Message[], latest = true) {
      if (!live()) return
      page = value
      latestPage = latest
      unpreparedImages.clear()
      actions.update(rows)
      if (!latest) {
        queued.clear()
        return
      }
      const keys = new Set(
        rows
          .filter((m) => m.sendStatus === "sent")
          .map((m) => m.clientMessageId)
          .filter(Boolean),
      )
      const drafts = rows.flatMap(display).filter((row) => !keys.has(row.clientMessageId))
      value.outbox = [...new Map(drafts.map((row) => [row.clientMessageId, row])).values()]
      for (const row of rows) {
        if (
          row.sendStatus === "failed" &&
          row.parsedBody?.type === "image" &&
          !(isRecord(row.attachment) && isRecord(row.attachment.prepared))
        )
          unpreparedImages.add(row.localId)
        if (row.clientMessageId) queued.delete(row.clientMessageId)
      }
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
          (!groupId && (mention.targetType !== "app" || mention.id !== builtinAssistantAppId)) ||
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
        submitting ||
        captured.submittingDraft ||
        captured.pendingReview
      )
        throw stale()
      const draft = storedContent(captured.body)
      const message = encodeMentions(draft.text, draft.mentions).trim()
      if (!message) throw invalid()
      const lengthError = messageLengthError(message)
      if (lengthError) throw new AuthFailure("invalid_draft", lengthError)
      const reply = draft.replyTarget?.id
      const link = !draft.mentions.length ? draftLink(message) : undefined
      const preview: OutgoingRow = {
        clientMessageId: "submitting:" + randomUUID(),
        localId: 0,
        text: draft.text.trim(),
        ...(link ? { rich: richBody(link) } : draft.markdown ? { markdown: message } : {}),
        time: Date.now(),
        status: "pending",
      }
      submitting = preview
      publishOutbox()
      try {
        if (reply) await verifyReply(reply)
        // 旧草稿仍可编辑，但已离群的对象不能借其历史提及直接送出。
        if (draft.mentions.length) {
          await members()
          if (draft.mentions.some((m) => names.get(m.id)?.targetType !== m.targetType))
            throw new AuthFailure(
              "mention_unavailable",
              "无法确认被提及的对象，请检查名单或移除提及后再发送",
            )
        }
        if (writable() !== handle || snapshotId !== input.snapshotId || input.editSeq !== editSeq)
          throw stale()
        await handle.send(
          captured,
          (body) => {
            const current = content(body)
            if (encodeMentions(current.text, current.mentions).trim() !== message) throw stale()
            return link ?? { type: current.markdown ? "markdown" : "text", content: message }
          },
          reply,
        )
      } finally {
        if (submitting === preview) {
          submitting = undefined
          publishOutbox()
        }
      }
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
    retry: (input: WriteInput<"retry">, image?: ImageRetry) => changeFailed(input, false, image),
    deleteFailed: (input: WriteInput<"deleteFailed">) => changeFailed(input, true),
    async read(input: WriteInput<"read">) {
      // 历史页的末条不一定是会话末条；只接受当前账号 SDK 会话列表的最新确认序号。
      const card = getRoom()
      if (
        !live() ||
        input.conversationId !== cid ||
        !card?.canRead ||
        !Number.isSafeInteger(card.lastSeq) ||
        card.lastSeq < Math.max(1, card.floor) ||
        input.seq !== card.lastSeq ||
        card.lastSeq <= card.lastRead ||
        reading === card.lastSeq
      )
        return null
      const seq = card.lastSeq
      reading = seq
      try {
        await client.conversations.markRead(cid, seq)
      } finally {
        if (reading === seq) reading = undefined
      }
      return null
    },
    members,
    invalidateMembers,
    close() {
      closed = true
      submitting = undefined
      queued.clear()
      lifetime.abort()
      stop?.()
      clearMembers()
      void editor?.close().catch(() => console.warn("离开时草稿写入未完成"))
    },
  }
}
