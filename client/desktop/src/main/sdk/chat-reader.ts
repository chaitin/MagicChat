import { uiPublicText } from "../../../../sdk/typescript/ui-message.ts"
import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import { isDeepStrictEqual } from "node:util"
import { AuthFailure, isRecord } from "../../shared/auth.ts"
import type { LocalSearchMessageResult } from "../../shared/account-data.ts"
import { cloudKeywordProblem } from "../../shared/sdk-office.ts"
import { sdkLastMessage } from "../../../../shared/conversation-preview.ts"
import { observeDraftPreviews } from "../../../../shared/draft-previews.ts"
import { createMessageTail } from "../../../../shared/message-tail.ts"
import {
  conversationActivity,
  displayTime,
  historyFloor,
  isRevoked,
  messageReply,
  messageSender,
} from "../../../../shared/sdk-display.ts"
import { formatMentionText } from "../../shared/message-mentions.ts"
import {
  participantFallback,
  participantKey,
  participantName,
} from "../../shared/participant-name.ts"
import { lookupNames, type NameSource } from "./participant-names.ts"
import { createChatWriter, type WriterAccess } from "./chat-writer.ts"
import { details } from "./chat-actions.ts"
import { richBody } from "./chat-bodies.ts"
import { messageTopic, topicLink, topicLinks, type TopicLink } from "./chat-topics.ts"
import { mediaIndex } from "./media-index.ts"
import { conversationTools } from "./conversation-tools.ts"
import type { ChatTarget } from "../../shared/sdk-compose.ts"
import type {
  ReadHit,
  ReadMessage,
  ReadMove,
  ReadPage,
  ReadQuery,
  ReadRoom,
  ReadScope,
  ReadSearch,
  ReadUpdate,
} from "../../shared/sdk-chat.ts"

type Client = ActiveAccount["client"]
type Room = Awaited<ReturnType<Client["conversations"]["list"]>>[number]
type Page = Awaited<ReturnType<Client["messages"]["list"]>>
type Message = Page["messages"][number]
type Confirmed = Extract<Message, { sendStatus: "sent" }>
type Source = {
  drafts?: Pick<Client["drafts"], "list" | "get">
  contacts?: NameSource
  state: Client["state"]
  sync?: Client["sync"]
  conversations: Pick<Client["conversations"], "watch">
  messages: Pick<Client["messages"], "watch" | "locate" | "search" | "searchCloud" | "list"> &
    Partial<Pick<Client["messages"], "get">>
  subscribe: Client["subscribe"]
}
const size = 40
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
const invalid = () => new AuthFailure("invalid_request", "无效的聊天读取请求")
const unavailable = () => new AuthFailure("conversation_unavailable", "会话不可用，请重新选择")
function searchResult(card: ReadRoom, hit: ReadHit): LocalSearchMessageResult {
  return {
    kind: "message",
    id: hit.id,
    conversationId: card.id,
    conversationName: card.title,
    conversationAvatarType: card.entity?.type ?? "group",
    conversationAvatarId: card.entity?.id ?? card.id,
    senderName: hit.author,
    summary: hit.snippet,
    createdAt: hit.time,
  }
}
function label(row: Room) {
  return (
    (row.type === "topic" && row.topicName) ||
    row.name ||
    row.entityProfile?.nickname ||
    row.entityProfile?.name ||
    { group: "群聊", app: "应用", topic: "话题", direct: "联系人" }[row.type]
  )
}
function room(row: Room, withSender: boolean): ReadRoom {
  const last = row.lastMessage
  const floor = historyFloor(row, Infinity)
  const visible = last && last.seq >= floor
  const { lastMessageSummary, lastMessageSender } = sdkLastMessage(visible ? last : null)
  const { lastChoiceSeq, lastMentionedSeq } = conversationActivity(row)
  // 话题可能先收到新消息时间，稍后才有摘要。只使用可见历史范围内的活动时间。
  const topicTime = row.type === "topic" && row.lastMessageSeq >= floor ? row.lastMessageAt : null
  return {
    id: row.id,
    title: label(row),
    memberCount: row.memberCount,
    entity: row.entityProfile
      ? { id: row.entityProfile.id, type: row.entityProfile.type }
      : undefined,
    builtin: row.isBuiltinAssistant,
    kind: row.type,
    parentId: row.parentId ?? null,
    sourceMessageId:
      row.type === "topic" && id(row.source_message_id) ? row.source_message_id : undefined,
    pinned: !!row.pinned || !!row.isBuiltinAssistant,
    muted: !!row.muted,
    unread: row.unreadCount,
    mentioned: row.mentioned,
    floor,
    lastRead: row.lastReadSeq,
    canRead: row.type !== "topic" || row.participating === true,
    canSend: row.canSend === true && (row.type !== "topic" || row.participating === true),
    canModerate: row.canModerateMessages === true,
    lastSeq: row.lastMessageSeq,
    lastChoiceSeq: lastChoiceSeq >= floor ? lastChoiceSeq : 0,
    lastMentionedSeq: lastMentionedSeq >= floor ? lastMentionedSeq : 0,
    lastMessageSender:
      withSender && (row.type === "group" || row.type === "topic") && lastMessageSender
        ? lastMessageSender
        : undefined,
    summary: lastMessageSummary,
    time: visible ? (row.lastMessageAt ?? last.createdAt) : (topicTime ?? row.createdAt),
  }
}
function confirmed(item: Message, card: ReadRoom): item is Confirmed {
  return (
    item.sendStatus === "sent" &&
    !!item.id &&
    item.conversationId === card.id &&
    item.conversation_id === card.id &&
    Number.isSafeInteger(item.seq) &&
    item.seq >= card.floor &&
    item.seq > 0
  )
}
function senderName(item: Confirmed, sender: ReturnType<typeof messageSender>) {
  if (!sender || sender.type === "system") return
  const profile = isRecord(item.senderProfile) ? item.senderProfile : undefined
  const matches =
    (!profile?.id || profile.id === sender.id) && (!profile?.type || profile.type === sender.type)
  return participantName(
    sender.id,
    matches && profile?.nickname,
    matches && profile?.name,
    item.senderName,
    item.sender_name,
    sender.name,
  )
}
function project(
  item: Confirmed,
  userId: string,
  mentionName?: (id: string) => string | undefined,
  full = false,
): ReadMessage {
  const sender = messageSender(item)
  const mine = sender?.type === "user" && sender.id === userId
  const author = mine
    ? "我"
    : sender?.type === "system"
      ? "系统"
      : (senderName(item, sender) ?? participantFallback(sender?.type))
  const base = {
    id: item.id,
    localId: item.localId,
    senderId: sender?.type === "system" ? undefined : sender?.id,
    senderType: sender?.type,
    seq: item.seq,
    mine,
    author,
    time: displayTime(item.createdAt, item.created_at) ?? "",
    replyTo: messageReply(item),
  }
  if (isRevoked(item)) return { ...base, text: "消息已撤回", kind: "revoked" }
  const body = item.parsedBody
  if (body?.type === "text" || body?.type === "markdown")
    return {
      ...base,
      kind: body.type,
      content: body.content,
      text: formatMentionText(body.content, (target) => mentionName?.(target.id)),
    }
  let summary = item.summary
  switch (body?.type) {
    case "ui":
      return {
        ...base,
        kind: "summary",
        text: uiPublicText(body),
        rich: body,
        uiChoice: item.uiChoice,
      }
    case "file":
      summary = "[文件] " + body.name
      break
    case "image":
      summary = "[图片] " + (body.caption ?? "")
      break
    case "video":
      summary = "[视频] " + (body.caption || body.name)
      break
    case "voice":
      summary = "[语音] " + body.transcript
      break
    case "card":
    case "link":
    case "chart":
    case "choice":
      return {
        ...base,
        kind: "summary",
        text: body.type === "choice" ? "[投票] " + body.content : body.title,
        ...(full && sender && (sender.type !== "system" || (body.type === "card" && body.rtc)) ? { rich: richBody(body) } : {}),
      }
    case "sticker":
      return { ...base, kind: "summary", text: "[表情]", stickerId: body.stickerId }
    case "forward_bundle":
      summary = "[合并转发] " + body.itemCount + " 条消息"
      break
  }
  return { ...base, text: summary || "[暂不支持的消息]", kind: "summary" }
}

type Preview = NonNullable<ReadMessage["replyPreview"]>

// 页外引用只传署名和摘要。原消息可能已撤回，不能直接把旧回复中保存的快照交给页面。
function replyPreview(
  row: Confirmed,
  card: ReadRoom,
  userId: string,
  local: Message | null,
  removed: ReadonlySet<number>,
  mentionName: (id: string) => string | undefined,
): Preview | undefined {
  const target = messageReply(row)
  if (!target || target === row.id || isRevoked(row)) return
  const snapshot = isRecord(row.reply_to) ? row.reply_to : undefined
  if (
    snapshot &&
    (snapshot.id !== target ||
      (snapshot.conversation_id != null && snapshot.conversation_id !== card.id) ||
      typeof snapshot.seq !== "number" ||
      !Number.isSafeInteger(snapshot.seq) ||
      snapshot.seq < Math.max(1, card.floor) ||
      snapshot.seq >= row.seq ||
      removed.has(snapshot.seq))
  )
    return
  if (local) {
    if (
      !confirmed(local, card) ||
      local.id !== target ||
      local.seq >= row.seq ||
      removed.has(local.seq)
    )
      return
    if (snapshot && snapshot.seq !== local.seq) return
    const { author, mine, senderId, senderType, text } = project(local, userId, mentionName)
    const revoked = snapshot && (isRevoked(snapshot) || snapshot.summary === "该消息已被撤回")
    return { author, mine, senderId, senderType, text: revoked ? "消息已撤回" : text }
  }
  if (!snapshot) return
  const sender = messageSender(snapshot)
  if (!sender || (sender.type !== "system" && !id(sender.id))) return
  const text = isRevoked(snapshot)
    ? "消息已撤回"
    : typeof snapshot.summary === "string"
      ? snapshot.summary.trim()
      : ""
  if (!text) return
  const mine = sender.type === "user" && sender.id === userId
  return {
    author: mine
      ? "我"
      : sender.type === "system"
        ? "系统"
        : (participantName(sender.id, sender.name) ?? participantFallback(sender.type)),
    senderId: sender.type === "system" ? undefined : sender.id,
    senderType: sender.type,
    mine,
    text: formatMentionText(text, (target) => mentionName(target.id)),
  }
}

// 一个已授权主窗口只保留一份列表和一个消息窗口。换页替换订阅，定位和搜索分别取消。
export function createChatReader(
  client: Source,
  userId: string,
  current: () => boolean,
  access?: WriterAccess,
) {
  let view: ReturnType<typeof observe> | undefined
  function observe(scope: ReadScope, send: (event: ReadUpdate) => void) {
    let live = true
    let rooms = new Map<string, ReadRoom>()
    let selected: ReadQuery | undefined
    let stopPage: (() => void) | undefined
    let projectionRequest: AbortController | undefined
    let movePage: ((input: ReadMove) => Promise<null>) | undefined
    let cancelMove: (() => void) | undefined
    let cancelGap: (() => void) | undefined
    let tail: ReturnType<typeof createMessageTail<Page>> | undefined
    let checkTail: (() => void) | undefined
    let writer: ReturnType<typeof createChatWriter> | undefined
    let search: AbortController | undefined, location: AbortController | undefined
    let cloud: { requestId: string; controller: AbortController; changed: Set<string> } | undefined
    let revision = 0
    const removedSequences = new Map<string, Set<number>>()
    const active = () => live && current()
    const assets = mediaIndex(active)
    const topics = topicLinks()
    let updateTopics: (() => void) | undefined
    let checkReplies: ((topicId: string, ids: string[]) => void) | undefined
    let checkSource: ((parentId: string, ids?: string[], removed?: number[]) => void) | undefined
    const emit = (event: ReadUpdate) => {
      if (active()) send(event)
    }
    let previews: ReadonlyMap<string, string> = new Map()
    let displayed: [string, string][] = []
    function publishDrafts() {
      if (!active() || (!previews.size && !displayed.length)) return
      // 只有当前窗口可读会话的单行文字可以跨 IPC，不交付完整草稿、引用或核对标记。
      const items = [...previews].filter(([id]) => rooms.get(id)?.canRead)
      if (isDeepStrictEqual(items, displayed)) return
      displayed = items
      emit({ ...scope, type: "draftPreviews", items })
    }
    const drafts =
      access &&
      client.drafts &&
      observeDraftPreviews(client.drafts, (values) => {
        previews = values
        publishDrafts()
      })
    const extras = access
      ? conversationTools(
          access,
          () => rooms,
          active,
          (query, status) =>
            emit({
              ...scope,
              type: "live",
              conversationId: query.conversationId,
              requestId: query.requestId,
              status,
            }),
          acceptTopic,
        )
      : undefined
    function clearPage() {
      tail?.close()
      tail = undefined
      checkTail = undefined
      cancelGap?.()
      cancelGap = undefined
      projectionRequest?.abort()
      cancelMove?.()
      movePage = undefined
      updateTopics = undefined
      checkReplies = undefined
      checkSource = undefined
      extras?.clear()
      assets.clearPage()
      writer?.close()
      writer = undefined
      selected = undefined
      location?.abort()
      stopPage?.()
      stopPage = undefined
    }
    function publish(next: Map<string, ReadRoom>) {
      for (const [key, previous] of rooms) {
        const card = next.get(key)
        if (!card || card.floor > previous.floor || (previous.canRead && !card.canRead)) {
          revision++
          search?.abort()
          cloud?.controller.abort()
          if (selected?.conversationId === key) clearPage()
          emit({ ...scope, type: "invalidated", conversationId: key, lostAccess: true })
        }
        if (selected?.conversationId === key && previous.canSend && !card?.canSend) {
          extras?.endTyping()
          writer?.cancelSelections()
        }
      }
      assets.prune(next)
      rooms = next
      topics.prune(rooms)
      if (selected && rooms.get(selected.conversationId)?.canSend) writer?.attach()
      emit({ ...scope, type: "rooms", rooms: [...rooms.values()] })
      checkTail?.()
      publishDrafts()
      updateTopics?.()
    }
    function acceptTopic(link: TopicLink, row?: Room) {
      const parent = rooms.get(link.parentId)
      const existing = rooms.get(link.id)
      if (
        !active() ||
        !parent ||
        parent.kind === "topic" ||
        link.seq < parent.floor ||
        link.id === parent.id ||
        topics.blocked(link.id)
      )
        return false
      if (
        existing &&
        (existing.kind !== "topic" ||
          existing.parentId !== parent.id ||
          existing.sourceMessageId !== link.sourceId)
      )
        return false
      if (
        row &&
        (!topicLink(row, parent) ||
          row.id !== link.id ||
          row.source_message_id !== link.sourceId ||
          row.source_message_seq !== link.seq ||
          !Number.isFinite(historyFloor(row, Infinity)))
      )
        return false
      const visible = topics.record(
        { ...link, archived: link.archived || row?.archived === true },
        row,
      )
      if (!visible && existing && (link.archived || row?.archived || row?.hidden)) {
        const next = new Map(rooms)
        next.delete(link.id)
        publish(next)
      } else if (visible && row && !rooms.has(link.id)) {
        // 单项补读可能早于列表订阅返回。只有 SDK 已校验的会话才可选择。
        publish(new Map(rooms).set(link.id, room(row, !!access)))
      } else updateTopics?.()
      return visible
    }
    function remove(ids: string[]) {
      const lost = new Set(ids)
      for (const id of lost) {
        topics.remove(id)
        removedSequences.delete(id)
      }
      const retained = new Map(rooms)
      for (const [key, item] of rooms)
        if (lost.has(key) || (item.parentId && lost.has(item.parentId))) retained.delete(key)
      publish(retained)
    }
    let stopRooms: (() => void) | undefined,
      watchId = 0
    function watchRooms() {
      const token = ++watchId
      stopRooms?.()
      stopRooms = client.conversations.watch(
        access ? { includeHidden: true } : {},
        (rows) => {
          if (!active() || token !== watchId) return
          const visible = rows.filter(
            (r) => !r.hidden && !r.archived && Number.isFinite(historyFloor(r, Infinity)),
          )
          const cards = new Map(visible.map((r) => [r.id, room(r, !!access)]))
          for (const row of rows) {
            if (row.type !== "topic") continue
            const parent = row.parentId ? cards.get(row.parentId) : undefined
            if (
              !access &&
              parent &&
              parent.kind !== "topic" &&
              row.source_message_seq == null &&
              row.source_message_id == null
            )
              continue
            const link = topicLink(row, parent)
            if (!link || !topics.record(link, row)) cards.delete(row.id)
          }
          if (access) assets.rooms(cards, visible)
          publish(cards)
        },
        () => {
          if (token === watchId)
            emit({ ...scope, type: "error", message: "暂时无法读取会话列表，请重新加载" })
        },
      )
    }
    const stopEvents = client.subscribe((event) => {
      if (!active()) return
      if (event.name === "draft.changed") void drafts?.update(event.data.conversationId)
      if (event.name === "outbox.failed") {
        emit({
          ...scope,
          type: "queueError",
          conversationId: event.data.conversationId,
          message:
            event.data.code === "storage"
              ? "本地收发记录读写失败，请检查可用空间。"
              : "待发队列异常。",
        })
      }
      if (event.name === "message.send_status_changed" && event.data.sendStatus === "pending") {
        writer?.onQueued(event.data)
      }
      if (selected && writer?.invalidateMembers(event)) {
        emit({
          ...scope,
          type: "membersChanged",
          conversationId: selected.conversationId,
          requestId: selected.requestId,
        })
      }
      if (event.name === "conversations.changed") {
        if (event.data.removed.length) {
          // 先丢弃旧列表的在途快照。列表已空时 watch 会主动拉取，不能让重复撤权触发无限重查。
          watchId++
          stopRooms?.()
          stopRooms = undefined
          remove(event.data.removed)
        }
        if (!stopRooms && (rooms.size || event.data.ids.length)) watchRooms()
      }
      if (event.name === "messages.changed") {
        revision++
        if (cloud) for (const key of event.data.ids ?? []) cloud.changed.add(key)
        if (event.data.removedSeqs?.length && rooms.has(event.data.conversationId)) {
          const removed = removedSequences.get(event.data.conversationId) ?? new Set<number>()
          for (const seq of event.data.removedSeqs) removed.add(seq)
          removedSequences.set(event.data.conversationId, removed)
        }
        if (event.data.ids?.length) checkReplies?.(event.data.conversationId, event.data.ids)
        checkSource?.(event.data.conversationId, event.data.ids, event.data.removedSeqs)
        emit({ ...scope, type: "invalidated", conversationId: event.data.conversationId })
      }
    })
    // 首值同步送达；首次读取由下方统一发起，只有后续恢复才重读空列表。
    let lastConnection: ReturnType<Source["state"]["current"]>["connection"] | undefined
    const stopState = client.state.subscribe(({ lifecycle, connection }) => {
      if (!active() || lifecycle !== "active" || connection === lastConnection) return
      const initial = lastConnection === undefined
      lastConnection = connection
      emit({ ...scope, type: "connection", state: connection })
      if (!initial && connection === "ready" && !rooms.size) watchRooms()
    })
    watchRooms()
    function select(initial: ReadQuery) {
      let query = initial
      if (!id(query?.requestId) || !id(query.conversationId)) throw invalid()
      const cid = query.conversationId
      if (!rooms.has(cid)) throw unavailable()
      if (query.mode === "locate") {
        if (!id(query.messageId)) throw invalid()
      } else if (query.mode === "before" || query.mode === "after") {
        if (!Number.isSafeInteger(query.seq) || query.seq <= 0) throw invalid()
      } else if (query.mode !== "latest") throw invalid()
      clearPage()
      selected = query
      const currentPage = () => active() && selected === query && rooms.has(cid)
      if (access) {
        const card = rooms.get(cid)!
        const group =
          card.kind === "group"
            ? cid
            : card.parentId && rooms.get(card.parentId)?.kind === "group"
              ? card.parentId
              : undefined
        writer = createChatWriter(
          access,
          userId,
          () => (currentPage() ? rooms.get(cid) : undefined),
          group,
          (draft) => {
            if (currentPage())
              emit({
                ...scope,
                type: "draft",
                conversationId: cid,
                requestId: query.requestId,
                draft,
              })
          },
          () => rooms,
          (link, row) => currentPage() && acceptTopic(link, row),
          (rows) => {
            if (currentPage())
              emit({
                ...scope,
                type: "outbox",
                conversationId: cid,
                requestId: query.requestId,
                rows,
              })
          },
          assets.memberAvatars,
        )
        writer.attach()
      }
      extras?.start(query, rooms.get(cid)!, writer)
      let windowPage: ReadPage | undefined
      let deliveredQuery = query
      let resolvedNames = new Map<string, string>()
      let windowLimit = size
      checkTail = () => {
        const card = rooms.get(cid)
        if (!currentPage() || query.mode !== "latest" || !windowPage || !card || !client.sync) {
          tail?.close()
          tail = undefined
          return
        }
        tail ??= createMessageTail<Page>(
          { state: client.state, messages: client.messages, sync: client.sync },
          cid,
          () => windowLimit,
          accept,
        )
        // 有明确缺口时复用下方 checkGap 的单次补拉，不同时发两种网络请求。
        tail.update(
          windowPage.gap || card.lastSeq < card.floor ? 0 : card.lastSeq,
          windowPage.messages.at(-1)?.seq ?? 0,
        )
      }
      let gapFailed = false
      let deliverPage: (() => void) | undefined
      function resetGap() {
        cancelGap?.()
        cancelGap = undefined
        gapFailed = false
      }
      // 实时回显可先于同步区间落库。先等 SDK 的定向校准，持续缺口只主动补拉一次。
      function checkGap() {
        if (cancelGap || gapFailed || !client.state.current().online) return
        const controller = new AbortController()
        const { signal } = controller
        const timer = setTimeout(async () => {
          if (signal.aborted || !currentPage()) return
          const previous = windowPage
          const result = await client.messages
            .list({ conversationId: cid, limit: windowLimit, refresh: true }, { signal })
            .catch(() => undefined)
          if (signal.aborted || !currentPage() || !windowPage?.gap) return
          cancelGap = undefined
          if (result && !result.gap && windowPage === previous) {
            accept(result)
            return
          }
          gapFailed = true
          windowPage.checkingGap = false
          deliverPage?.()
        }, 800)
        cancelGap = () => {
          clearTimeout(timer)
          controller.abort()
        }
      }
      function fail(error: unknown) {
        if (!currentPage()) return
        resetGap()
        deliverPage = undefined
        projectionRequest?.abort()
        resolvedNames.clear()
        cancelMove?.()
        windowPage = undefined
        checkTail?.()
        updateTopics = undefined
        checkReplies = undefined
        checkSource = undefined
        assets.clearPage()
        extras?.update({ messages: [], gap: true, before: false, after: false })
        writer?.update({ messages: [], before: false, after: false, gap: true }, [], false)
        writer?.cancelSelections()
        const code = (error as { code?: string })?.code
        if (code === "conversation_unavailable" || code === "forbidden") {
          remove([cid])
          return
        }
        emit({
          ...scope,
          type: "error",
          requestId: query.requestId,
          message:
            query.mode === "locate" ? "该条消息已撤回或暂时无法定位" : "消息暂时无法读取，请重试",
        })
      }
      function sourceLink(page: Page, card: ReadRoom) {
        if (!writer || page.hasMoreBefore || page.gap) return
        const link = topics.source(card, page.sourceMessage, rooms)
        if (link && !removedSequences.get(link.parentId)?.has(link.seq)) return link
      }
      function accept(page: Page) {
        const card = rooms.get(cid)
        if (!card || !currentPage()) return
        const rows = page.messages.filter((m): m is Confirmed => confirmed(m, card))
        const anchor = query.mode === "locate" ? query.messageId : undefined
        if (anchor && !rows.some((row) => row.id === anchor && !isRevoked(row))) {
          fail(new AuthFailure("message_unavailable", "定位失败"))
          return
        }
        projectionRequest?.abort()
        projectionRequest = new AbortController()
        const { signal } = projectionRequest
        const inPage = new Set(rows.map((m) => m.id))
        const targets = new Set<string>()
        // 话题首条是父会话的消息。只信任经关系核对的标识，正文与附件从 SDK 本地可见记录重读。
        const source = sourceLink(page, card)
        checkSource = undefined
        if (source) {
          targets.add(source.sourceId)
          checkSource = (parentId, ids, removed) => {
            if (parentId !== source.parentId || !currentPage()) return
            if (
              (ids || removed) &&
              !ids?.includes(source.sourceId) &&
              !removed?.includes(source.seq)
            )
              return
            // 父会话变更不会触发话题的 watch。先收回旧内容与资源，再核对最新记录。
            if (windowPage?.source) {
              delete windowPage.source
              assets.clearSource()
              deliverPage?.()
            }
            accept(page)
          }
        }
        for (const row of rows) {
          const target = messageReply(row)
          if (id(target) && !inPage.has(target) && !isRevoked(row)) targets.add(target)
        }
        const get = client.messages.get ?? access?.client.messages.get
        if (targets.size && get) {
          // get 只查 SDK 本地库，不翻页、不标读；同一窗口内多次引用只查一次。
          const local = new Map<string, Message | null>()
          const reads = Array.from(targets, async (target) => {
            const item = await get(target, { signal })
            local.set(target, item)
          })
          void Promise.allSettled(reads).then(() => {
            if (signal.aborted || !currentPage()) return
            renderPage(page, rows, rooms.get(cid)!, local, signal)
          })
        } else {
          renderPage(
            page,
            rows,
            card,
            new Map(Array.from(targets, (target) => [target, null])),
            signal,
          )
        }
      }
      function renderPage(
        page: Page,
        rows: Confirmed[],
        card: ReadRoom,
        local: Map<string, Message | null>,
        signal: AbortSignal,
      ) {
        // 翻页后的首份快照可能被更新的订阅覆盖，只在真正交付时切换滚动锚点。
        let moved = deliveredQuery !== query
        deliveredQuery = query
        const labels = new Map<string, string>()
        for (const row of rows) {
          const sender = messageSender(row)
          const name = senderName(row, sender)
          if (sender?.id && name && !isRevoked(row)) labels.set(sender.id, name)
        }
        const mentionName = (id: string) => writer?.label(id) ?? labels.get(id)
        const removed = removedSequences.get(cid) ?? new Set<number>()
        const value: ReadPage = {
          messages: rows.map((m) => {
            const projected = project(m, userId, mentionName, !!writer)
            const original = projected.replyTo ? local.get(projected.replyTo) : undefined
            if (original !== undefined)
              projected.replyPreview = replyPreview(m, card, userId, original, removed, mentionName)
            if (writer) projected.details = details(m, card, userId)
            return projected
          }),
          before: page.hasMoreBefore,
          after: page.hasMoreAfter,
          gap: page.gap,
        }
        let source: Confirmed | undefined
        const link = sourceLink(page, card)
        const parent = link && rooms.get(link.parentId)
        const original = link && local.get(link.sourceId)
        if (
          parent &&
          original &&
          confirmed(original, parent) &&
          original.id === link.sourceId &&
          original.seq === link.seq &&
          !original.virtual_type &&
          !isRevoked(original)
        ) {
          const sender = messageSender(original)
          if (sender && sender.type !== "system" && id(sender.id)) {
            source = original
            value.source = project(original, userId, mentionName, true)
            delete value.source.replyTo
          }
        }
        if (moved || !page.gap) resetGap()
        if (page.gap && query.mode === "latest") {
          checkGap()
          value.checkingGap = !!cancelGap
        }
        windowPage = value
        checkTail?.()
        updateTopics = undefined
        checkReplies = undefined
        writer?.update(value, page.messages, query.mode === "latest")
        if (access) assets.page(value, page.messages, userId, cid, mentionName, source)
        // 仅复用仍在当前消息窗口内的身份。资料补全不参与提及白名单，也不阻塞首屏。
        const names = new Map<string, string>()
        const senders = new Map<string, { type: "user" | "app"; id: string }>()
        function collect(m: Preview) {
          if (m.mine || !m.senderId || !m.senderType || m.senderType === "system") return
          const key = participantKey(m.senderType, m.senderId)
          const peer = card.entity
            ? card.entity.type === m.senderType && card.entity.id === m.senderId
            : card.kind === "app" && m.senderType === "app"
          const name = participantName(m.senderId, m.author, peer && card.title)
          if (name) names.set(key, name)
          senders.set(key, { type: m.senderType, id: m.senderId })
        }
        if (value.source) collect(value.source)
        for (const m of value.messages) {
          if (m.kind === "revoked") continue
          collect(m)
          if (m.replyPreview) collect(m.replyPreview)
        }
        const missing = []
        for (const [key, sender] of senders) {
          if (names.has(key)) continue
          const cached = resolvedNames.get(key)
          if (cached) names.set(key, cached)
          else missing.push(sender)
        }
        resolvedNames = names
        function named<T extends Preview>(m: T): T {
          if (
            !m.senderId ||
            !m.senderType ||
            m.senderType === "system" ||
            m.mine ||
            participantName(m.senderId, m.author)
          )
            return m
          const author = names.get(participantKey(m.senderType, m.senderId))
          return author ? { ...m, author } : m
        }
        const deliver = () => {
          if (signal.aborted) return
          const messages = value.messages.map((m) => {
            if (m.kind === "revoked") return m
            return m.replyPreview ? { ...named(m), replyPreview: named(m.replyPreview) } : named(m)
          })
          extras?.update(value)
          emit({
            ...scope,
            type: "page",
            page: {
              ...value,
              ...(value.source && { source: named(value.source) }),
              messages,
              outbox: writer?.outbox(),
            },
            ...(moved ? { range: query } : {}),
            conversationId: cid,
            requestId: query.requestId,
          })
          moved = false
        }
        if (writer && card.kind !== "topic") {
          const base = value.messages.map((m, i) => {
            const topic =
              m.kind !== "revoked" &&
              !rows[i].virtual_type &&
              m.senderType &&
              m.senderType !== "system"
                ? messageTopic(rows[i].topic)
                : undefined
            if (topic?.archived)
              acceptTopic({
                id: topic.conversationId,
                parentId: cid,
                sourceId: m.id,
                seq: m.seq,
                archived: true,
              })
            return topic ? { ...m, topic } : m
          })
          const projectTopics = () => base.map((m) => topics.project(cid, m, rooms))
          value.messages = projectTopics()
          // 撤回可能附带一条系统消息，此时最新消息不再是被撤回的那条。只核对预览命中的本地记录。
          checkReplies = (topicId, ids) => {
            const child = rooms.get(topicId)
            if (!access || child?.parentId !== cid || child.kind !== "topic") return
            const preview = value.messages.find((m) => m.topic?.conversationId === topicId)?.topic
            for (const reply of preview?.recentReplies ?? []) {
              if (!ids.includes(reply.id)) continue
              void access.client.messages
                .get(reply.id)
                .then((item) => {
                  const latest = rooms.get(topicId)
                  if (
                    !currentPage() ||
                    !latest ||
                    latest.parentId !== cid ||
                    !item ||
                    !confirmed(item, latest) ||
                    item.id !== reply.id ||
                    !isRevoked(item)
                  )
                    return
                  topics.revokeReply(reply.id)
                  updateTopics?.()
                })
                .catch(() => {})
            }
          }
          updateTopics = () => {
            if (!currentPage()) return
            const next = projectTopics()
            if (
              !next.some(
                (m, i) =>
                  !isDeepStrictEqual(m.topic, value.messages[i].topic) ||
                  m.details?.canStartTopic !== value.messages[i].details?.canStartTopic,
              )
            )
              return
            value.messages = next
            deliver()
          }
        }
        deliverPage = deliver
        deliver()
        if (missing.length && client.contacts && currentPage() && windowPage === value) {
          void lookupNames(client.contacts, missing, signal).then((result) => {
            if (signal.aborted || !currentPage() || windowPage !== value || !result.size) return
            for (const [key, name] of result) names.set(key, name)
            deliver()
          })
        }
      }
      // 翻页仅替换消息订阅，不重建会话、编辑器和媒体权限。保留相邻的 40 条作滚动锚点。
      movePage = ({ direction }) => {
        const previous = windowPage
        const rows = previous?.messages
        if (!currentPage() || !previous || !rows?.length) throw unavailable()
        if (direction !== "before" && direction !== "after" && direction !== "latest")
          throw invalid()
        if (cancelMove && direction !== "latest") throw invalid()
        cancelMove?.()
        const older = direction === "before"
        const overlap = Math.min(size, rows.length)
        const edge = older ? rows[0].seq : rows[rows.length - 1].seq
        const next: ReadQuery = {
          conversationId: cid,
          requestId: query.requestId,
          ...(direction === "latest"
            ? { mode: "latest" as const }
            : { mode: direction, seq: edge }),
        }
        const range =
          direction === "latest"
            ? {}
            : older
              ? { beforeSeq: rows[overlap - 1].seq + 1 }
              : { afterSeq: rows[rows.length - overlap].seq - 1 }
        return new Promise<null>((resolve, reject) => {
          let stop: (() => void) | undefined
          const cancel = () => {
            if (cancelMove !== cancel) return
            cancelMove = undefined
            clearTimeout(timer)
            stop?.()
            reject(unavailable())
          }
          const timer = setTimeout(cancel, 15000)
          cancelMove = cancel
          const receive = (page: Page) => {
            if (!currentPage()) return
            if (query === next) return accept(page)
            if (cancelMove !== cancel) return
            const card = rooms.get(cid)!
            const visible = page.messages.filter((m): m is Confirmed => confirmed(m, card))
            if (direction !== "latest") {
              // SDK 可能先返回本地重叠区，再异步补拉缺口；此时不动当前画面。
              const progressed = visible.some((m) => (older ? m.seq < edge : m.seq > edge))
              if (!progressed && page.gap) return
              if (
                !visible.some((m) => m.seq === edge) ||
                (!progressed && (older ? page.hasMoreBefore : page.hasMoreAfter))
              )
                return cancel()
            }
            cancelMove = undefined
            clearTimeout(timer)
            stopPage?.()
            stopPage = () => stop?.()
            selected = query = next
            tail?.close()
            tail = undefined
            windowLimit = size + overlap
            accept(page)
            resolve(null)
          }
          const failed = (error: unknown) => {
            if (query === next) return fail(error)
            if (cancelMove !== cancel) return
            cancel()
            const code = (error as { code?: string })?.code
            if (code === "conversation_unavailable" || code === "forbidden") fail(error)
          }
          try {
            stop = client.messages.watch(
              { conversationId: cid, limit: size + overlap, ...range },
              receive,
              failed,
            )
            if (cancelMove !== cancel && query !== next) stop()
          } catch (error) {
            failed(error)
          }
        })
      }
      const receiveInitial = (page: Page) => {
        if (query === initial) accept(page)
      }
      const failInitial = (reason: unknown) => {
        if (query === initial) fail(reason)
      }
      if (query.mode === "locate") {
        const messageId = query.messageId
        location = new AbortController()
        void client.messages
          .locate(
            { conversationId: cid, messageId: query.messageId, before: 20, after: 19 },
            { signal: location.signal },
          )
          .then((page) => {
            if (!currentPage()) return
            const pivot = page.messages[page.targetIndex],
              last = page.messages.at(-1)
            if (
              !pivot ||
              !confirmed(pivot, rooms.get(cid)!) ||
              pivot.id !== messageId ||
              isRevoked(pivot) ||
              !last?.seq
            )
              throw new AuthFailure("message_unavailable", "定位失败")
            // 已覆盖尾部的定位不固定上界。离线时先保留定位，补齐后原地恢复实时模式。
            if (!page.hasMoreAfter) {
              const follow: ReadQuery = {
                conversationId: cid,
                requestId: query.requestId,
                mode: "latest",
                focusMessageId: messageId,
              }
              if (!page.gap) selected = query = follow
              stopPage = client.messages.watch(
                { conversationId: cid, limit: size },
                (value) => {
                  if (!currentPage() || (query !== initial && query !== follow)) return
                  if (query === initial && !value.gap && !value.hasMoreAfter) {
                    selected = query = follow
                  }
                  accept(value)
                },
                (error) => {
                  if (query === initial || query === follow) fail(error)
                },
              )
              return
            }
            // 真正的历史窗口保留原上界，不把阅读位置推回最新页。
            stopPage = client.messages.watch(
              { conversationId: cid, beforeSeq: last.seq + 1, limit: page.messages.length },
              receiveInitial,
              failInitial,
            )
          })
          .catch(fail)
      } else {
        stopPage = client.messages.watch(
          {
            conversationId: cid,
            limit: size,
            ...(query.mode === "before"
              ? { beforeSeq: query.seq }
              : query.mode === "after"
                ? { afterSeq: query.seq }
                : {}),
          },
          receiveInitial,
          failInitial,
        )
      }
      return null
    }
    async function find(input: ReadSearch) {
      if (
        typeof input.keyword !== "string" ||
        !input.keyword.trim() ||
        input.keyword.length > 120 ||
        (input.cursor != null && (typeof input.cursor !== "string" || input.cursor.length > 2048))
      )
        throw invalid()
      search?.abort()
      const controller = (search = new AbortController()),
        stamp = revision
      const result = await client.messages.search(
        { keyword: input.keyword.trim(), limit: 20, cursor: input.cursor },
        { signal: controller.signal },
      )
      if (!active() || controller.signal.aborted || stamp !== revision)
        throw new AuthFailure("cancelled", "搜索结果已变化")
      const hits: ReadHit[] = []
      for (const item of result.items) {
        const card = rooms.get(item.conversationId)
        if (!card || !confirmed(item, card) || isRevoked(item)) continue
        const projected = project(item, userId)
        hits.push({
          conversationId: card.id,
          id: item.id,
          seq: item.seq,
          snippet: projected.text.slice(0, 200),
          author: projected.author,
          time: projected.time,
        })
      }
      return { hits, nextCursor: result.nextCursor }
    }
    // 云端结果只作定位入口，不写本地消息库，也不把服务端正文或头像地址交给页面。
    async function searchCloud(requestId: string, keyword: string) {
      if (!id(requestId) || typeof keyword !== "string") throw invalid()
      const problem = cloudKeywordProblem(keyword)
      if (problem) throw new AuthFailure("invalid_keyword", problem)
      cloud?.controller.abort()
      const controller = new AbortController()
      const changed = new Set<string>()
      cloud = { requestId, controller, changed }
      try {
        const { items } = await client.messages.searchCloud(
          { keyword: keyword.trim() },
          { signal: controller.signal },
        )
        if (!active() || controller.signal.aborted) throw new AuthFailure("cancelled", "搜索已取消")
        const hits: LocalSearchMessageResult[] = []
        for (const { conversation, message } of items) {
          const card = rooms.get(conversation.id)
          if (
            !card?.canRead ||
            card.kind !== conversation.type ||
            message.conversation_id !== card.id ||
            !id(message.id) ||
            !Number.isSafeInteger(message.seq) ||
            message.seq < Math.max(card.floor, 1) ||
            isRevoked(message) ||
            removedSequences.get(card.id)?.has(message.seq) ||
            changed.has(message.id)
          )
            continue
          const sender = message.sender
          hits.push(
            searchResult(card, {
              id: message.id,
              conversationId: card.id,
              seq: message.seq,
              author:
                sender.type === "user" && sender.id === userId
                  ? "我"
                  : (participantName(sender.id, message.sender_name) ??
                    participantFallback(sender.type)),
              snippet: message.summary.slice(0, 200),
              time: message.created_at,
            }),
          )
        }
        return hits
      } finally {
        if (cloud?.controller === controller) cloud = undefined
      }
    }
    return {
      scope,
      assets,
      extras,
      searchCloud,
      cancelCloudSearch(requestId: string) {
        if (cloud && cloud.requestId === requestId) cloud.controller.abort()
      },
      async local(keyword: string) {
        const result = await find({ keyword })
        return {
          items: result.hits.flatMap((hit) => {
            const card = rooms.get(hit.conversationId)
            return card ? [searchResult(card, hit)] : []
          }),
          hasMore: !!result.nextCursor,
        }
      },
      foreground: () =>
        active() && selected?.mode === "latest" ? selected.conversationId : undefined,
      resumeMessages() {
        if (active() && selected?.mode === "latest") tail?.resume()
      },
      recordingTarget(): ChatTarget | undefined {
        if (
          !active() ||
          !access?.focused() ||
          !selected ||
          !writer ||
          !rooms.get(selected.conversationId)?.canSend
        )
          return
        return { ...scope, conversationId: selected.conversationId, requestId: selected.requestId }
      },
      writer(input: ChatTarget) {
        if (
          !active() ||
          !writer ||
          !selected ||
          selected.requestId !== input.requestId ||
          selected.conversationId !== input.conversationId
        )
          throw unavailable()
        return writer
      },
      select,
      move(input: ReadMove) {
        if (
          !movePage ||
          selected?.requestId !== input.requestId ||
          selected.conversationId !== input.conversationId
        )
          throw unavailable()
        return movePage(input)
      },
      deselect(input: ChatTarget) {
        // 离开聊天页只收回本次消息窗口，不中断会话列表、未读和撤权更新。
        if (
          selected &&
          selected.requestId === input.requestId &&
          selected.conversationId === input.conversationId
        )
          clearPage()
        return null
      },
      find,
      close() {
        live = false
        drafts?.close()
        extras?.close()
        assets.close()
        clearPage()
        search?.abort()
        cloud?.controller.abort()
        stopRooms?.()
        stopState()
        stopEvents()
        rooms.clear()
      },
    }
  }
  function get(scope: ReadScope) {
    if (
      !view ||
      !current() ||
      scope.targetId !== view.scope.targetId ||
      scope.viewId !== view.scope.viewId
    )
      throw unavailable()
    return view
  }
  return {
    async local(keyword: string) {
      if (!access || !view || !current()) throw unavailable()
      return view.local(keyword)
    },
    async searchCloud(requestId: string, keyword: string) {
      if (!access || !view || !current()) throw unavailable()
      return view.searchCloud(requestId, keyword)
    },
    cancelCloudSearch(requestId: string) {
      if (!id(requestId)) throw invalid()
      view?.cancelCloudSearch(requestId)
      return null
    },
    endTyping: () => view?.extras?.endTyping(),
    taskCard(input: ChatTarget, projectId: string, taskId: string) {
      const extra = get(input).extras
      if (!extra) throw unavailable()
      return extra.taskCard(input, projectId, taskId)
    },
    tools(scope: ReadScope) {
      const extra = get(scope).extras
      if (!extra) throw unavailable()
      return extra.commands
    },
    foreground: () => view?.foreground(),
    resumeMessages: () => view?.resumeMessages(),
    recordingTarget: () => view?.recordingTarget(),
    start(scope: ReadScope, send: (event: ReadUpdate) => void) {
      if (!id(scope.viewId) || !current()) throw invalid()
      view?.close()
      view = observe({ targetId: scope.targetId, viewId: scope.viewId }, send)
      return null
    },
    stop(scope: ReadScope) {
      get(scope).close()
      view = undefined
      return null
    },
    select(input: ReadScope & ReadQuery) {
      return get(input).select(input)
    },
    move(input: ReadMove) {
      return get(input).move(input)
    },
    deselect(input: ChatTarget) {
      return get(input).deselect(input)
    },
    search(input: ReadScope & ReadSearch) {
      return get(input).find(input)
    },
    writer(input: ChatTarget) {
      return get(input).writer(input)
    },
    messageActions(input: ChatTarget) {
      const { react, vote, forward, revoke, reedit, quote, topic } = get(input).writer(input)
      return { react, vote, forward, revoke, reedit, quote, topic }
    },
    media(input: ReadScope) {
      if (!access) throw unavailable()
      return { client: access.client, assets: get(input).assets }
    },
    close() {
      view?.close()
      view = undefined
    },
  }
}
