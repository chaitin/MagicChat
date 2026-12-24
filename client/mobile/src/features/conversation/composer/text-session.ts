import type { SDKClient } from "@/adapters/sdk/contracts"
import { createDraftMentionTemplate, type DraftMention } from "@/features/conversation/composer/mention-draft"

type Client = SDKClient
export type TextClient = Pick<Client, "drafts"> & { messages: Pick<Client["messages"], "send"> }
type ReviewKind = "text" | "media" | "transcript"
const reviewWarning = "发送结果未确认。请核对本地队列和会话记录，不要重新发送。"
export type TextState = {
  value: string
  mentions?: DraftMention[]
  phase: "loading" | "ready" | "sending" | "review" | "unavailable"
  review?: ReviewKind
  warning?: string
}

// 快速返回同一会话时，新页面要等上一个页面的末次保存完成。不同 Client 不共享草稿。
const writes = new WeakMap<Client["drafts"], Map<string, Promise<void>>>()
function ordered<T>(drafts: Client["drafts"], id: string, work: () => Promise<T>) {
  const queue = writes.get(drafts) ?? new Map<string, Promise<void>>()
  writes.set(drafts, queue)
  const result = (queue.get(id) ?? Promise.resolve()).then(work)
  const finish = () => {
    if (queue.get(id) === tail) queue.delete(id)
  }
  const tail = result.then(finish, finish)
  queue.set(id, tail)
  return result
}

type Listener = (state: TextState, replaced: boolean) => void
// 同一会话可同时留在原聊天页和定位页。草稿、发送锁和核对状态属于会话，不属于页面。
const rooms = new WeakMap<TextClient, Map<string, ReturnType<typeof createRoom>>>()
// 只保留写失败的最后一版，不持有页面回调，也不跨 SDK 实例恢复。
const unsaved = new WeakMap<TextClient, Map<string, TextState>>()

export function createTextSession(client: TextClient, id: string, publish: Listener) {
  let active = rooms.get(client)
  if (!active) {
    active = new Map()
    rooms.set(client, active)
  }
  let room = active.get(id)
  if (!room) {
    room = createRoom(client, id)
    active.set(id, room)
  }
  return room.attach(publish, () => active.delete(id))
}

function createRoom(client: TextClient, id: string) {
  const { drafts, messages } = client
  let state: TextState = { value: "", phase: "loading" }
  const listeners = new Set<Listener>()
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function update(next: TextState, origin?: Listener) {
    const changed = next.value !== state.value || next.mentions !== state.mentions
    state = next
    for (const listener of listeners) listener(next, changed && listener !== origin)
  }
  function preserve(next: TextState, origin?: Listener) {
    dirty = true
    const entries = unsaved.get(client) ?? new Map<string, TextState>()
    entries.set(id, next)
    unsaved.set(client, entries)
    update(next, origin)
  }
  const ready = ordered(drafts, id, async () => {
    // 等上一页的写入结束，再选择磁盘或未保存的编辑（包括主动清空）。
    const pending = unsaved.get(client)?.get(id)
    if (pending) {
      dirty = true
      update(pending)
      return
    }
    const draft = await drafts.get(id)
    if (draft && typeof draft.text !== "string") throw Error("invalid_draft")
    const value = typeof draft?.text === "string" ? draft.text : ""
    const mentions = Array.isArray(draft?.mentions)
      ? draft.mentions.filter(
          (m): m is DraftMention =>
            m &&
            typeof m.id === "string" &&
            typeof m.label === "string" &&
            ["all", "app", "user"].includes(m.targetType) &&
            Number.isInteger(m.start) &&
            Number.isInteger(m.end) &&
            m.start >= 0 &&
            m.end <= value.length &&
            value.slice(m.start, m.end) === "@" + m.label,
        )
      : []
    const review = draft?.review
    const fields = { value, ...(mentions.length ? { mentions } : {}) }
    if (review === "text" || review === "media" || review === "transcript") {
      update({ ...fields, phase: "review", review, warning: reviewWarning })
    } else update({ ...fields, phase: "ready" })
  }).catch(() => update({ value: "", phase: "unavailable", warning: "无法读取草稿，请重新打开会话。" }))

  function flush() {
    clearTimeout(timer)
    if (!dirty || state.phase !== "ready") return
    dirty = false
    const saved = state
    return ordered(drafts, id, async () => {
      try {
        if (saved.value) {
          await drafts.save(id, {
            text: saved.value,
            ...(saved.mentions?.length ? { mentions: saved.mentions } : {}),
          })
        } else await drafts.clear(id)
        unsaved.get(client)?.delete(id)
        if (state === saved && saved.warning) update({ ...state, warning: undefined })
      } catch {
        if (state === saved) preserve({ ...saved, warning: "草稿未保存，请检查本机存储。" })
      }
    })
  }
  function edit(origin: Listener, value: string, mentions?: DraftMention[]) {
    if (state.phase !== "ready") return
    dirty = true
    update({ value, mentions, phase: "ready" }, origin)
    clearTimeout(timer)
    timer = setTimeout(flush, 300)
  }
  function submit(origin: Listener, kind: ReviewKind, dispatch: () => Promise<unknown>) {
    const { value, phase, mentions } = state
    if (phase !== "ready") return
    clearTimeout(timer)
    dirty = false
    update({ value, mentions, phase: "sending" })
    const draft = { text: value, ...(mentions?.length ? { mentions } : {}) }
    // 先记下待核对状态，防止进程在 SDK 已受理、JS 尚未收到回执之间退出。
    // 附件只保存类型，绝不把本机路径或录音写进草稿。
    return ordered(drafts, id, async () => {
      try {
        await drafts.save(id, { ...draft, review: kind })
        unsaved.get(client)?.delete(id)
      } catch {
        preserve({
          value,
          mentions,
          phase: "ready",
          warning: "无法保存发送状态，本次没有提交。请检查本机存储。",
        })
        return false
      }
      try {
        await dispatch()
      } catch (error) {
        if ((error as { outcome?: string })?.outcome === "unknown") {
          update({ value, mentions, phase: "review", review: kind, warning: reviewWarning })
          return false
        }
        let warning = "消息未受理，已保留输入。"
        try {
          if (value) await drafts.save(id, draft)
          else await drafts.clear(id)
        } catch {
          warning += "草稿未保存。"
          preserve({ value, mentions, phase: "ready", warning })
          return false
        }
        update({ value, mentions, phase: "ready", warning })
        return false
      }
      const retained = kind !== "text" && value ? { value, mentions } : { value: "" }
      try {
        if (retained.value) await drafts.save(id, draft)
        else await drafts.clear(id)
        update({ ...retained, phase: "ready" }, origin)
      } catch {
        preserve(
          { ...retained, phase: "ready", warning: "消息已受理，但草稿清除失败，请勿重复发送。" },
          origin,
        )
      }
      return true
    })
  }
  function send(origin: Listener, replyToMessageId?: string, template?: string) {
    // 即使 React 尚未提交新一帧，旧页面的回调也不能用过期文本或提及覆盖最新草稿。
    const content = createDraftMentionTemplate(state.value, state.mentions ?? []).trim()
    if (!content || (template !== undefined && template.trim() !== content)) return false
    return submit(origin, "text", () =>
      messages.send({
        conversationId: id,
        body: { type: "text", content },
        ...(replyToMessageId ? { replyToMessageId } : {}),
      }),
    )
  }
  let resolving = false
  async function resolveReview(restore: boolean) {
    if (resolving || state.phase !== "review") return
    resolving = true
    const value = restore || state.review !== "text" ? state.value : ""
    const mentions = value ? state.mentions : undefined
    try {
      await ordered(drafts, id, () =>
        value
          ? drafts.save(id, { text: value, ...(mentions?.length ? { mentions } : {}) })
          : drafts.clear(id),
      )
      update({ value, mentions, phase: "ready" })
    } catch {
      update({ ...state, warning: "核对状态未保存，发送仍已暂停。请检查本机存储。" })
    } finally {
      resolving = false
    }
  }
  function attach(publish: Listener, release: () => void) {
    const listener: Listener = (next, replaced) => publish(next, replaced)
    listeners.add(listener)
    if (state.phase !== "loading") listener(state, false)
    let closed = false
    return {
      ready,
      edit(value: string, mentions?: DraftMention[]) {
        if (!closed) edit(listener, value, mentions)
      },
      send(replyToMessageId?: string, template?: string) {
        if (!closed) return send(listener, replyToMessageId, template)
      },
      sendOther(kind: Exclude<ReviewKind, "text">, dispatch: () => Promise<void>) {
        if (!closed) return submit(listener, kind, dispatch)
      },
      resolveReview(restore: boolean, expected = state) {
        if (!closed && expected === state) return resolveReview(restore)
      },
      flush: () => (closed ? undefined : flush()),
      close() {
        if (closed) return
        closed = true
        listeners.delete(listener)
        if (!listeners.size) release()
        return flush()
      },
    }
  }
  return { attach }
}
