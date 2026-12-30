import type { desktopResources } from "@magicchat/client-sdk/desktop"
import { AuthFailure } from "../../shared/auth.ts"
import {
  participantFallback,
  participantKey,
  participantName,
} from "../../shared/participant-name.ts"
import { lookupNames } from "./participant-names.ts"
import {
  displayTime,
  historyFloor,
  isRevoked,
  messageSender,
} from "../../../../shared/sdk-display.ts"
import type { ForwardItem, ReadQuery, ReadRoom, ReadPage } from "../../shared/sdk-chat.ts"
import type { ChatTarget } from "../../shared/sdk-compose.ts"
import type {
  HistoryPage,
  LiveStatus,
  ToolInput,
  LocalHistoryQuery,
  LocalHistoryPage,
  LocalTopicRow,
  LocalFileRow,
} from "../../shared/sdk-tools.ts"
import { validateStickerUpload } from "../../../../shared/sticker-image-processing.ts"
import { parseTaskLink } from "../../../../shared/task-links.ts"
import { readImage, withUpload } from "./directory.ts"
import type { WriterAccess, createChatWriter } from "./chat-writer.ts"
import { topicLink, type TopicChange } from "./chat-topics.ts"

const unavailable = () => new AuthFailure("conversation_unavailable", "当前内容已变化，请重新打开")
const invalid = () => new AuthFailure("invalid_input", "参数或操作不受支持")
const localLimit = 50
// 暂存文件也算 SDK 的本地写入。只解释表情接口明确返回的拒绝，
// 断线、超时或回执异常仍由统一的写入保护处理，不能重传。
function stickerFailure(error: unknown): never {
  switch ((error as { code?: string } | null)?.code) {
    case "invalid_request":
      throw new AuthFailure("invalid_request", "表情参数不符合要求，请检查图片格式、尺寸和名称")
    case "sticker_limit_reached":
      throw new AuthFailure("sticker_limit_reached", "已达到收藏上限，请先移除一些表情")
    case "request_too_large":
      throw new AuthFailure("request_too_large", "表情文件不能超过 512 KiB")
    case "sticker_animation_too_large":
      throw new AuthFailure(
        "sticker_animation_too_large",
        "动画帧像素总量过大，请减少帧数或缩小尺寸",
      )
    default:
      throw error
  }
}

export function conversationTools(
  { client, focused }: WriterAccess,
  rooms: () => ReadonlyMap<string, ReadRoom>,
  active: () => boolean,
  report: (query: ReadQuery, status: LiveStatus) => void,
  acceptTopic?: TopicChange,
) {
  const lifetime = new AbortController()
  let selected: ReadQuery | undefined,
    writer: ReturnType<typeof createChatWriter> | undefined,
    page: ReadPage | undefined
  let controller = new AbortController(),
    stopTyping: (() => void) | undefined,
    stopPresence: (() => void) | undefined
  let typing = false,
    timeout: ReturnType<typeof setTimeout> | undefined
  const stickers = new Map<string, boolean>(),
    topics = new Set<string>(),
    hidden = new Set<string>()
  let historyVersion = 0,
    stickerVersion = 0
  function ensure() {
    if (!active() || lifetime.signal.aborted) throw unavailable()
  }
  function current(input: ChatTarget) {
    ensure()
    const room = rooms().get(input.conversationId)
    if (
      !room ||
      !selected ||
      selected.conversationId !== input.conversationId ||
      selected.requestId !== input.requestId
    )
      throw unavailable()
    return room
  }
  function editable(input: ChatTarget) {
    if (!current(input).canSend || !writer) throw unavailable()
    return writer
  }
  function localQuery(input: LocalHistoryQuery) {
    const room = current(input)
    if (room.kind === "topic" || !room.canRead) throw unavailable()
    const { keyword = "", cursor } = input
    if (
      typeof keyword !== "string" ||
      keyword.length > 128 ||
      (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 128))
    )
      throw invalid()
    const stamp = ++historyVersion
    return {
      room,
      keyword: keyword.trim(),
      cursor,
      options: { signal: controller.signal },
      check() {
        const latest = current(input)
        if (stamp !== historyVersion || !latest.canRead || latest.floor !== room.floor)
          throw unavailable()
      },
    }
  }
  function endTyping() {
    clearTimeout(timeout)
    if (typing && selected) void client.typing.stop(selected.conversationId).catch(() => {})
    typing = false
  }
  function clear() {
    endTyping()
    stopTyping?.()
    stopPresence?.()
    stopTyping = stopPresence = undefined
    controller.abort()
    selected = undefined
    page = undefined
    writer = undefined
    historyVersion++
    stickerVersion++
    stickers.clear()
    topics.clear()
  }
  function permitted(id: string, preview = false) {
    if (typeof id !== "string" || !id) return false
    function contains(m: Pick<ForwardItem, "stickerId" | "bundle">): boolean {
      return m.stickerId === id || !!m.bundle?.some(contains)
    }
    return (
      stickers.has(id) ||
      !!(preview && page?.source && contains(page.source)) ||
      !!page?.messages.some((m) => m.kind !== "revoked" && contains(m)) ||
      !!page?.outbox?.some((m) => m.stickerId === id)
    )
  }
  function checkReaction(input: ToolInput<"reactionUsers">) {
    current(input)
    if (
      !page?.messages.some(
        (m) => m.id === input.messageId && m.details?.reactions.some((r) => r.text === input.text),
      )
    )
      throw unavailable()
  }
  const commands = {
    async manage(input: ToolInput<"manage">) {
      ensure()
      const { action, conversationId: id } = input
      if (action === "restore") {
        if (!hidden.has(id)) throw unavailable()
        const row = await client.conversations.get(id, { signal: lifetime.signal })
        ensure()
        if (!row?.hidden || row.archived || !hidden.delete(id)) throw unavailable()
        await client.conversations.restore(id)
      } else {
        const card = rooms().get(id)
        if (!card) throw unavailable()
        if (action === "pin" && !card.builtin && typeof input.enabled === "boolean")
          await client.conversations.pin(id, input.enabled)
        else if (action === "mute" && typeof input.enabled === "boolean")
          await client.conversations.mute(id, input.enabled)
        else if (action === "dismiss" && !card.builtin) await client.conversations.dismiss(id)
        else throw invalid()
      }
      return null
    },
    async hidden() {
      const rows = await client.conversations.list(
        { includeHidden: true },
        { signal: lifetime.signal },
      )
      ensure()
      hidden.clear()
      return rows
        .filter(
          (row) => row.hidden && !row.archived && (!row.parentId || rooms().has(row.parentId)),
        )
        .map((row) => {
          hidden.add(row.id)
          return { id: row.id, title: row.name || row.entityProfile?.name || "会话" }
        })
    },
    async localAttachments(input: LocalHistoryQuery): Promise<LocalHistoryPage<LocalFileRow>> {
      const { room, keyword, cursor, options, check } = localQuery(input)
      const result = await client.messages.listAttachments(
        { conversationId: room.id, type: "file", keyword, cursor, limit: localLimit },
        options,
      )
      check()
      const items: LocalFileRow[] = []
      for (const m of result.items) {
        if (
          m.sendStatus !== "sent" ||
          m.conversationId !== room.id ||
          m.conversation_id !== room.id ||
          !Number.isSafeInteger(m.seq) ||
          m.seq < room.floor ||
          m.seq < 1 ||
          isRevoked(m) ||
          m.parsedBody?.type !== "file"
        )
          continue
        const { name, sizeBytes } = m.parsedBody
        items.push({
          id: m.id,
          createdAt: displayTime(m.createdAt, m.created_at) ?? "",
          body: { name, sizeBytes },
        })
      }
      return { items, nextCursor: result.nextCursor }
    },
    async localTopics(input: LocalHistoryQuery): Promise<LocalHistoryPage<LocalTopicRow>> {
      const { room, keyword, cursor, options, check } = localQuery(input)
      const offset = Number(cursor ?? 0)
      if (!Number.isSafeInteger(offset) || offset < 0 || (cursor && String(offset) !== cursor))
        throw invalid()
      // 侧栏会排除旧话题和归档项。按父会话读取 SDK 本地快照，先匹配标题再分页。
      const rows = await client.conversations.list({ parentId: room.id }, options)
      check()
      const term = keyword.toLowerCase()
      const matches = rows.flatMap((row) => {
        const link = topicLink(row, room)
        const name = row.topicName || row.name || "话题"
        const floor = historyFloor(row, Infinity)
        if (!link || row.hidden || !Number.isFinite(floor) || !name.toLowerCase().includes(term))
          return []
        return [{ row, link, name, floor }]
      })
      const items = await Promise.all(
        matches
          .slice(offset, offset + localLimit)
          .map(async ({ row, link, name, floor }): Promise<LocalTopicRow> => {
            // 优先复用已校验的当前页；其余来源只读本地，不为填头像拉取历史。
            const shown = page?.messages.find((m) => m.id === link.sourceId && m.seq === link.seq)
            let sender = shown && shown.kind !== "revoked" ? messageSender(shown) : undefined
            if (!shown) {
              const source = await client.messages.get(link.sourceId, options)
              if (
                source?.sendStatus === "sent" &&
                source.conversation_id === room.id &&
                source.conversationId === room.id &&
                source.id === link.sourceId &&
                source.seq === link.seq &&
                !isRevoked(source)
              )
                sender = messageSender(source)
            }
            const last = row.lastMessage
            return {
              id: row.id,
              name,
              createdAt: displayTime(row.createdAt, row.created_at) ?? "",
              lastMessageSummary:
                last && last.seq >= floor ? (last.revoked ? "消息已撤回" : last.summary) : "",
              avatarType: room.entity?.type ?? "topic",
              avatarId: room.entity?.id ?? row.id,
              topic: {
                sourceMessageId: link.sourceId,
                sourceSender:
                  sender && sender.type !== "system"
                    ? { type: sender.type, id: sender.id }
                    : undefined,
              },
            }
          }),
      )
      check()
      return {
        items,
        nextCursor: matches.length > offset + localLimit ? String(offset + localLimit) : null,
      }
    },
    async history(input: ToolInput<"history">): Promise<HistoryPage> {
      const room = current(input),
        { kind, cursor } = input
      if (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 2048))
        throw invalid()
      const stamp = ++historyVersion,
        options = { signal: controller.signal }
      function check() {
        current(input)
        if (stamp !== historyVersion) throw unavailable()
      }
      if (kind === "files") {
        const result = await client.messages.listCloudAttachments(
          { conversationId: room.id, cursor, limit: 30 },
          options,
        )
        check()
        return {
          items: result.items
            .filter((m) => m.seq >= room.floor)
            .map((m) => ({ id: m.message_id, title: m.name, extra: m.created_at })),
          nextCursor: result.nextCursor,
        }
      }
      if (kind === "topics" && room.kind !== "topic") {
        const result = await client.topics.list(
          { parentId: room.id, status: "all", cursor, limit: 30 },
          options,
        )
        check()
        topics.clear()
        return {
          items: result.items.map((row) => {
            topics.add(row.id)
            return { id: row.id, title: row.name, archived: row.topic.archived }
          }),
          nextCursor: result.nextCursor,
        }
      }
      throw invalid()
    },
    async selectTopic(input: ToolInput<"selectTopic">) {
      const parent = current(input)
      const source = () =>
        page?.messages.find(
          (m) =>
            m.kind !== "revoked" &&
            m.seq >= parent.floor &&
            m.topic?.conversationId === input.id &&
            !m.topic.archived,
        )
      const origin = source()
      if (parent.kind === "topic" || (!origin && !topics.has(input.id))) throw unavailable()
      const row = await client.conversations.get(input.id, {
        refresh: true,
        signal: controller.signal,
      })
      const card = current(input)
      if (!row || row.id !== input.id || row.hidden || row.archived) throw unavailable()
      const link = topicLink(row, card)
      if (!link) throw unavailable()
      if (origin) {
        const latest = source()
        if (
          !latest ||
          latest.id !== origin.id ||
          latest.seq !== origin.seq ||
          link.sourceId !== origin.id ||
          link.seq !== origin.seq
        )
          throw unavailable()
      } else if (!topics.has(input.id)) throw unavailable()
      if (acceptTopic && !acceptTopic(link, row)) throw unavailable()
      return row.id
    },
    async typing(input: ToolInput<"typing">) {
      const card = current(input)
      if (
        input.active !== true ||
        !focused() ||
        !writer ||
        !card.canSend ||
        !(card.kind === "app" || card.kind === "direct")
      ) {
        endTyping()
        return null
      }
      clearTimeout(timeout)
      timeout = setTimeout(endTyping, 5000)
      if (!typing) {
        typing = true
        const query = selected
        try {
          await client.typing.start(card.id, "正在输入")
        } catch (error) {
          if (query === selected) typing = false
          throw error
        }
      }
      return null
    },
    async reactionUsers(input: ToolInput<"reactionUsers">) {
      checkReaction(input)
      const { signal } = controller
      const rows = await client.messages.listReactionUsers(
        input.conversationId,
        input.messageId,
        input.text,
        { signal },
      )
      checkReaction(input)
      if (signal.aborted) throw unavailable()
      const users = rows.map(({ id, type = "user", name, profile }) => {
        const matches =
          (!profile?.id || profile.id === id) && (!profile?.type || profile.type === type)
        return {
          id,
          type,
          name: participantName(id, matches && profile?.nickname, matches && profile?.name, name),
        }
      })
      const missing = users.filter((user) => !user.name)
      const names =
        missing.length && client.contacts
          ? await lookupNames(client.contacts, missing, signal)
          : undefined
      checkReaction(input)
      if (signal.aborted) throw unavailable()
      return users.map(({ id, type, name }) => ({
        id,
        type,
        name: name ?? names?.get(participantKey(type, id)) ?? participantFallback(type),
      }))
    },
    async stickerList(input: ToolInput<"stickerList">) {
      editable(input)
      const stamp = ++stickerVersion,
        opts = { signal: controller.signal }
      let list = await client.stickers.list(opts)
      if (input.refresh === true || !list.initialized) list = await client.stickers.refresh(opts)
      editable(input)
      if (stamp !== stickerVersion) throw unavailable()
      stickers.clear()
      const personal = new Set(list.items.map((s) => s.id))
      const builtin = new Set(list.builtinItems.map((s) => s.id))
      return [...list.items, ...list.builtinItems].flatMap((s) => {
        if (stickers.has(s.id)) return []
        stickers.set(s.id, personal.has(s.id))
        return [
          { id: s.id, name: s.name, personal: personal.has(s.id), builtin: builtin.has(s.id) },
        ]
      })
    },
    async stickerImage(input: ToolInput<"stickerImage">, io: typeof desktopResources) {
      current(input)
      if (!permitted(input.id, true)) throw unavailable()
      const signal = controller.signal
      const handle = await client.stickers.acquireImage(input.id, {
        variant: input.thumbnail ? "thumbnail" : "original",
        signal,
      })
      const url = await readImage(io, handle, signal, 5 * 1024 * 1024)
      current(input)
      if (signal.aborted || !permitted(input.id, true)) throw unavailable()
      return url
    },
    async stickerEdit(input: ToolInput<"stickerEdit">) {
      editable(input)
      if (input.action === "upload") {
        if (!(input.bytes instanceof ArrayBuffer) || typeof input.name !== "string") throw invalid()
        const name = input.name.trim()
        if (!name || [...name].length > 8 || /\p{Cc}/u.test(name))
          throw new AuthFailure("invalid_sticker_name", "表情名称限 1 到 8 个字，不能包含控制字符")
        try {
          validateStickerUpload(new Uint8Array(input.bytes))
        } catch (error) {
          throw new AuthFailure(
            "invalid_sticker",
            error instanceof Error ? error.message : "请检查表情图片",
          )
        }
        const result = await withUpload(input.bytes, (source) => {
          editable(input)
          return client.stickers.upload({ source, name }).catch(stickerFailure)
        })
        return { syncPending: result.syncPending }
      }
      if (!permitted(input.id)) throw unavailable()
      if (input.action === "add") {
        const result = await client.stickers.add(input.id).catch(stickerFailure)
        return { syncPending: result.syncPending }
      }
      if (input.action !== "remove" || !stickers.get(input.id)) throw invalid()
      const result = await client.stickers.remove(input.id)
      stickers.delete(input.id)
      return { syncPending: result.syncPending }
    },
    async sendSticker(input: ToolInput<"sendSticker">) {
      const handle = editable(input)
      if (!stickers.has(input.id)) throw unavailable()
      return handle.sendSticker(input.snapshotId, input.id, () => {
        if (editable(input) !== handle || !stickers.has(input.id)) throw unavailable()
      })
    },
    async usage() {
      const stats = await client.storage.getUsage({ signal: lifetime.signal })
      ensure()
      return {
        history: stats.history.sizeBytes,
        avatars: stats.avatars.sizeBytes,
        stickers: stats.stickers.sizeBytes,
        attachments: Object.values(stats.attachments).reduce((n, s) => n + s.sizeBytes, 0),
      }
    },
    async retryConnection() {
      ensure()
      await client.reconnect()
      return null
    },
  }
  return {
    commands,
    // 仅用于主窗口从可见卡片打开任务；输入里的项目和任务标识本身不是授权。
    taskCard(input: ChatTarget, projectId: string, taskId: string) {
      const view = selected
      function matches(row: Pick<ForwardItem, "rich" | "bundle">): boolean {
        const task = row.rich?.type === "card" && parseTaskLink(row.rich.url)
        return (
          !!(task && task.projectId === projectId && task.taskId === taskId) ||
          !!row.bundle?.some(matches)
        )
      }
      function verify() {
        current(input)
        if (
          selected !== view ||
          !page ||
          !(
            page.messages.some((m) => m.kind !== "revoked" && matches(m)) ||
            (page.source && matches(page.source))
          )
        )
          throw unavailable()
      }
      verify()
      return verify
    },
    clear,
    endTyping,
    close() {
      clear()
      lifetime.abort()
    },
    update(next: ReadPage) {
      page = next
    },
    start(query: ReadQuery, card: ReadRoom, handle: typeof writer) {
      selected = query
      controller = new AbortController()
      writer = handle
      if (card.kind !== "direct" && card.kind !== "app") return
      const live = () => active() && selected === query && rooms().has(card.id)
      if (card.entity && card.entity.type !== "group")
        stopPresence = client.presence.watch(card.entity.type, card.entity.id, (p) => {
          if (live()) report(query, { online: p.online })
        })
      stopTyping = client.typing.watch(card.id, (state) => {
        if (live()) report(query, { typing: state?.status ?? "" })
      })
    },
  }
}
