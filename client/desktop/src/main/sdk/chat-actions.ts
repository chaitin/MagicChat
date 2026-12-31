import { uiChoice } from "../../../../sdk/typescript/ui-message.ts"
import { randomUUID } from "node:crypto"
import { isUnconfirmedWrite } from "./ipc-writes.ts"
import { fromUser, isRevoked, messageSender } from "../../../../shared/sdk-display.ts"
import { AuthFailure, isRecord } from "../../shared/auth.ts"
import type { ReadRoom, ReadPage } from "../../shared/sdk-chat.ts"
import type { ChatDraft, WriteInput } from "../../shared/sdk-compose.ts"
import type {
  ForwardReceipt,
  MessageDetails,
  SharedCard,
  VoteView,
} from "../../shared/sdk-actions.ts"
import { parseMentionTemplate } from "../../shared/message-mentions.ts"
import { normalizeOutgoingRichMessageBody } from "../account/rich-message-input.ts"
import { validateForwardRequest } from "../account/forward-request.ts"
import type { WriteSource } from "./chat-writer.ts"
import type { TopicChange, TopicLink } from "./chat-topics.ts"
import type { ActiveAccount } from "@magicchat/client-sdk/desktop"

type Client = ActiveAccount["client"]
type Message = Awaited<ReturnType<Client["messages"]["list"]>>["messages"][number]
type Sent = Extract<Message, { sendStatus: "sent" }>
type Editor = ReturnType<Client["drafts"]["bind"]>
const invalid = () => new AuthFailure("invalid_action", "当前消息或操作不可用，请刷新后重试")
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function reactionText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    Array.from(value).length <= 32 &&
    !/[\p{Cc}\u2028\u2029]/u.test(value)
  )
}
function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0
}
function firstParticipant(users: unknown) {
  const first = Array.isArray(users) ? users[0] : undefined
  if (!isRecord(first) || typeof first.id !== "string" || !first.id.trim()) return
  if (first.type != null && first.type !== "user" && first.type !== "app") return
  return {
    id: first.id,
    type: first.type ?? "user",
    name: typeof first.name === "string" ? first.name.trim() : "",
  } as const
}
export function details(item: Sent, room: ReadRoom, userId: string): MessageDetails | undefined {
  const body = item.parsedBody
  const sender = messageSender(item)
  if (
    isRevoked(item) ||
    !body ||
    body.type === "unknown" ||
    body.type === "system_event" ||
    item.virtual_type ||
    !sender ||
    sender.type === "system"
  )
    return
  const reactions = Array.isArray(item.reactions)
    ? item.reactions.flatMap((r) =>
        isRecord(r) && reactionText(r.text) && count(r.count)
          ? [
              {
                text: r.text,
                count: count(r.count),
                mine: r.reacted_by_me === true,
                first: firstParticipant(r.users),
              },
            ]
          : [],
      )
    : []
  let choice: VoteView | undefined
  if (body.type === "choice" && isRecord(item.choice)) {
    const state = item.choice
    const ids = Array.isArray(state.my_option_ids) ? state.my_option_ids : []
    const options = Array.isArray(state.options) ? state.options : []
    choice = {
      selection: body.selection,
      total: count(state.response_count),
      mine: ids.filter((id) => typeof id === "string" && body.options.some((o) => o.id === id)),
      options: body.options.map(({ id, label }) => ({
        id,
        label,
        count: count(options.find((o) => o?.id === id)?.response_count),
      })),
    }
  }
  const canDiscuss = room.canSend && body.type !== "sticker" && body.type !== "forward_bundle"
  return {
    canReact: canDiscuss,
    canForward: body.type !== "choice",
    canStartTopic: room.kind !== "topic" && !item.topic && canDiscuss,
    canRevoke: (sender.type === "user" && sender.id === userId) || !!room.canModerate,
    reactions,
    choice,
  }
}

type Context = {
  onTopic?: TopicChange
  client: WriteSource
  userId: string
  room: () => ReadRoom | undefined
  rooms: () => ReadonlyMap<string, ReadRoom>
  page: () => ReadPage | undefined
  editor: (snapshotId: string) => Editor
  sendOther: (snapshotId: string, dispatch: (reply?: string) => Promise<Message>) => Promise<void>
  label: (id: string) => string | undefined
}
export function createMessageActions({
  onTopic,
  client,
  userId,
  room,
  rooms,
  page,
  editor,
  sendOther,
  label,
}: Context) {
  const pending = new Set<string>()
  const editable = new Map<string, { text: string; markdown: boolean }>()
  const cards = new Map<string, SharedCard>()
  let visible = new Map<string, Sent>()
  let retry: { id: string; plan: Parameters<Client["messages"]["forward"]>[0] } | undefined
  function current() {
    const c = room()
    if (!c || !page()) throw invalid()
    return c
  }
  function row(id: string) {
    const c = current(),
      item = visible.get(id)
    if (!item || item.seq < c.floor || isRevoked(item) || item.conversationId !== c.id)
      throw invalid()
    const rights = details(item, c, userId)
    if (!rights) throw invalid()
    return { item, rights }
  }
  async function once<T>(key: string, work: () => Promise<T>, closesRoom = false) {
    if (pending.has(key)) throw new AuthFailure("busy", "该操作正在处理中")
    pending.add(key)
    try {
      const value = await work()
      // 归档成功会立即关闭当前话题，不能把这个关闭当成写入失败。
      if (!room() && !closesRoom) throw invalid()
      return value
    } catch (error) {
      if (isUnconfirmedWrite(error))
        throw new AuthFailure("unconfirmed", "操作结果未确认，请先核对会话，不要重复提交")
      throw error
    } finally {
      pending.delete(key)
    }
  }
  function update(rows: Message[]) {
    const c = current()
    visible = new Map()
    cards.clear()
    cards.set("user:" + userId, { entityType: "user", entityId: userId, name: "我的名片" })
    if (c.kind === "group")
      cards.set("group:" + c.id, { entityType: "group", entityId: c.id, name: c.title })
    for (const item of rows) {
      if (
        item.sendStatus !== "sent" ||
        item.conversation_id !== c.id ||
        item.conversationId !== c.id ||
        item.seq < c.floor ||
        !page()?.messages.some((m) => m.id === item.id)
      )
        continue
      visible.set(item.id, item)
      const sender = messageSender(item)
      if (
        isRevoked(item) ||
        !sender ||
        !uuid.test(sender.id) ||
        sender.id === userId ||
        !(sender.type === "user" || sender.type === "app")
      )
        continue
      const name = page()?.messages.find((m) => m.id === item.id)?.author
      if (name)
        cards.set(sender.type + ":" + sender.id, {
          entityType: sender.type,
          entityId: sender.id,
          name,
        })
    }
    for (const key of editable.keys()) if (!visible.has(key)) editable.delete(key)
  }
  const commands = {
    async cards(_input: WriteInput<"cards">) {
      if (!current().canSend) throw invalid()
      return [...cards.values()]
    },
    rich(input: WriteInput<"rich">) {
      return once("rich", async () => {
        const c = current()
        const body = normalizeOutgoingRichMessageBody(input.body)
        const cardKey =
          body.type === "entity_card" ? body.entity_type + ":" + body.entity_id : undefined
        if (cardKey && (typeof body.entity_type !== "string" || !cards.has(cardKey)))
          throw invalid()
        await sendOther(input.snapshotId, (replyToMessageId) => {
          // 保存核对标记期间可能已切换会话或失去权限。此时尚未发出消息。
          if (!current().canSend || (cardKey && !cards.has(cardKey))) throw invalid()
          return client.messages.send({ conversationId: c.id, body, replyToMessageId })
        })
        return null
      })
    },
    revoke({ messageId }: WriteInput<"revoke">) {
      return once("revoke:" + messageId, async () => {
        const c = current(),
          { item, rights } = row(messageId)
        if (!rights.canRevoke) throw invalid()
        const response = await client.messages.revoke(c.id, messageId)
        const result = response.message
        if (
          !room() ||
          !isRecord(result) ||
          result.id !== item.id ||
          result.conversation_id !== c.id ||
          result.seq !== item.seq ||
          !result.revoked_at
        )
          throw new AuthFailure("unconfirmed", "撤回结果待核对，请刷新会话")
        const body = result.editable_body
        if (
          fromUser(item, userId) &&
          isRecord(result.sender) &&
          result.sender.type === "user" &&
          result.sender.id === userId &&
          (!result.revoked_by_user_id || result.revoked_by_user_id === userId) &&
          isRecord(body) &&
          (body.type === "text" || body.type === "markdown") &&
          typeof body.content === "string" &&
          body.content.length <= 100000
        ) {
          editable.set(messageId, { text: body.content, markdown: body.type === "markdown" })
        }
        return { editable: editable.has(messageId) }
      })
    },
    async reedit({ messageId, snapshotId }: WriteInput<"reedit">) {
      const source = editable.get(messageId),
        item = visible.get(messageId)
      if (!current().canSend || !source || !item || !isRevoked(item)) throw invalid()
      const handle = editor(snapshotId)
      if (handle.current().body) throw new AuthFailure("draft_conflict", "请先处理输入框里的草稿")
      const draft: ChatDraft = {
        text: "",
        markdown: source.markdown,
        mentions: [],
        replyTarget: null,
      }
      for (const part of parseMentionTemplate(source.text, (t) => label(t.id))) {
        if (part.type === "text") {
          draft.text += part.text
          continue
        }
        const start = draft.text.length
        draft.text += part.label
        draft.mentions.push({
          start,
          end: draft.text.length,
          label: part.label.slice(1),
          id: part.id,
          targetType: part.targetType,
        })
      }
      handle.update(draft)
      editable.delete(messageId)
      return null
    },
    react({ messageId, text, reacted }: WriteInput<"react">) {
      return once("react:" + messageId, async () => {
        const { rights } = row(messageId)
        if (
          !rights.canReact ||
          !reactionText(text) ||
          typeof reacted !== "boolean" ||
          rights.reactions.some((r) => r.text === text && r.mine) === reacted
        )
          throw invalid()
        await client.messages.react({ conversationId: current().id, messageId, text, reacted })
        return null
      })
    },
    vote({ messageId, optionIds }: WriteInput<"vote">) {
      return once("vote:" + messageId, async () => {
        const c = current(),
          target = row(messageId),
          ui = target.item.parsedBody?.type === "ui" ? uiChoice(target.item.parsedBody) : undefined,
          vote = ui
            ? {
                selection: ui.selection,
                mine: target.item.uiChoice?.answer ?? [],
                options: ui.options,
              }
            : target.rights.choice
        if (
          !c.canSend ||
          !vote ||
          vote.mine.length ||
          !Array.isArray(optionIds) ||
          !optionIds.length ||
          optionIds.length > vote.options.length ||
          new Set(optionIds).size !== optionIds.length ||
          (vote.selection === "single" && optionIds.length !== 1) ||
          optionIds.some((id) => !vote.options.some((o) => o.id === id))
        )
          throw invalid()
        await client.messages.vote({ conversationId: c.id, messageId, optionIds })
        return null
      })
    },
    forward(input: WriteInput<"forward">) {
      return once("forward", async (): Promise<ForwardReceipt> => {
        const c = current()
        let plan: Parameters<Client["messages"]["forward"]>[0]
        if ("retryId" in input) {
          if (!retry || retry.id !== input.retryId) throw invalid()
          plan = retry.plan
        } else {
          const request = input.plan
          if (!request) throw invalid()
          plan = validateForwardRequest({
            clientForwardId: randomUUID(),
            sourceConversationId: c.id,
            messageIds: request.messageIds,
            targetConversationIds: request.targetConversationIds,
            mode: request.mode,
          })
        }
        if (
          !plan.messageIds.every((id) => row(id).rights.canForward) ||
          !plan.targetConversationIds.every((id) => rooms().get(id)?.canSend)
        )
          throw invalid()
        retry = undefined
        const result = await client.messages.forward(plan)
        const failed = result.results
          .filter((r) => r.status === "failed")
          .map((r) => r.conversationId)
        if (failed.length)
          retry = { id: randomUUID(), plan: { ...plan, targetConversationIds: failed } }
        return {
          failed,
          retryId: retry?.id,
          syncPending: result.results.some((r) => r.status === "sent" && r.syncPending),
        }
      })
    },
    topic(input: WriteInput<"topic">) {
      return once(
        "topic",
        async () => {
          const c = current()
          let id = c.id
          let link: TopicLink | undefined
          if (input.action === "create") {
            const { item, rights } = row(input.messageId)
            const displayed = page()?.messages.find((m) => m.id === item.id && m.seq === item.seq)
            if (
              !rights.canStartTopic ||
              !displayed ||
              displayed.topic ||
              displayed.details?.canStartTopic === false
            )
              throw invalid()
            const { conversation } = await client.topics.create(id, input.messageId)
            if (
              !isRecord(conversation) ||
              conversation.type !== "topic" ||
              conversation.id === id ||
              typeof conversation.id !== "string" ||
              !uuid.test(conversation.id) ||
              !isRecord(conversation.topic) ||
              conversation.topic.parent_conversation_id !== id ||
              conversation.topic.source_message_id !== item.id ||
              conversation.topic.source_message_seq !== item.seq ||
              typeof conversation.topic.archived !== "boolean"
            )
              throw new AuthFailure("unconfirmed", "话题创建结果未确认，请先核对话题列表")
            id = conversation.id
            const source = visible.get(item.id)
            if (!room() || !source || source.seq !== item.seq || isRevoked(source))
              return { id, syncPending: true }
            link = {
              id,
              parentId: c.id,
              sourceId: item.id,
              seq: item.seq,
              archived: conversation.topic.archived,
            }
            onTopic?.(link)
          } else {
            if (c.kind !== "topic" || !c.parentId) throw invalid()
            const detail = await client.topics.get(id)
            if (
              current().parentId !== detail.parentConversation.id ||
              detail.conversation.id !== id ||
              (c.sourceMessageId &&
                detail.conversation.topic.source_message_id !== c.sourceMessageId) ||
              detail.conversation.topic.archived
            )
              throw invalid()
            if (
              input.action === "participate" &&
              detail.canParticipate &&
              !detail.conversation.topic.participating
            )
              await client.topics.participate(id)
            else if (input.action === "archive" && detail.canArchive) {
              const { conversation } = await client.topics.archive(id)
              if (
                !isRecord(conversation) ||
                conversation.id !== id ||
                !isRecord(conversation.topic) ||
                conversation.topic.archived !== true
              )
                throw new AuthFailure("unconfirmed", "归档结果未确认，请先核对话题列表")
              const meta = detail.conversation.topic
              if (room())
                onTopic?.({
                  id,
                  parentId: c.parentId,
                  sourceId: meta.source_message_id,
                  seq: meta.source_message_seq,
                  archived: true,
                })
            } else throw new AuthFailure("forbidden", "当前账号无权执行此话题操作")
          }
          // 远端命令已经成功，补读失败只提示同步，不能再执行一次写命令。
          if (!room()) return { id, syncPending: true }
          const refreshed = await client.conversations.get(id, { refresh: true }).catch(() => null)
          if (link) {
            const source = visible.get(link.sourceId)
            if (
              !room() ||
              !source ||
              source.seq !== link.seq ||
              isRevoked(source) ||
              !refreshed ||
              refreshed.id !== id ||
              refreshed.type !== "topic" ||
              refreshed.parentId !== c.id ||
              refreshed.source_message_id !== source.id ||
              refreshed.source_message_seq !== source.seq
            )
              return { id, syncPending: true }
            if (onTopic && !onTopic(link, refreshed)) return { id, syncPending: true }
          }
          return { id, syncPending: !refreshed }
        },
        input.action === "archive",
      )
    },
  }
  return { update, commands }
}
