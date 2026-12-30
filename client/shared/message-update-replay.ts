type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid update response")
  return value as RecordValue
}
const position = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("Invalid update position")
  return Number(value)
}
const rows = (value: unknown): RecordValue[] => {
  if (!Array.isArray(value)) throw new Error("Invalid update list")
  return value.map(record)
}

export type MessageUpdateReplay = {
  conversationIds: string[]
  request: (path: string, body?: RecordValue) => Promise<unknown>
  cursor: (id: string) => number | Promise<number>
  commit: (
    id: string,
    messages: RecordValue[],
    removedSeqs: number[],
    eventSeq: number,
  ) => void | Promise<void>
  isCurrent?: (id: string) => boolean
}

/** Durable events advance independently of new messages. Commit bodies before their cursor. */
export async function replayMessageUpdates(input: MessageUpdateReplay) {
  const current = (id: string) => input.isCurrent?.(id) !== false
  const ids = [...new Set(input.conversationIds)].filter(current)
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100)
    const response = record(
      await input.request(`/api/client/v2/sync/state?ids=${encodeURIComponent(batch.join(","))}`),
    )
    const states = rows(response.conversations)
    const jobs = states.filter((state) => batch.includes(String(state.id)) && !state.error)
    let nextJob = 0
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(3, jobs.length) }, async () => {
        while (nextJob < jobs.length) {
          const state = jobs[nextJob++]!
          const id = String(state.id)
          const head = position(state.last_event_seq)
          let after = position(await input.cursor(id))
          let pages = 0
          while (after < head && current(id)) {
            if (++pages > 10) throw new Error("Message update replay needs another round")
            const result = record(
              await input.request("/api/client/v2/sync/events", {
                conversations: [{ id, after_seq: after, through_seq: head, limit: 100 }],
              }),
            )
            const page = rows(result.conversations).find((item) => item.id === id)
            if (page?.error) break // Access may have been removed since the state request.
            if (!page || page.deferred) throw new Error("Message update replay deferred")
            const through = position(page.next_seq)
            if (through <= after || through > head || page.through_seq !== head)
              throw new Error("Invalid update cursor")
            const targets = new Set<number>()
            let previous = after
            for (const event of rows(page.events)) {
              const seq = position(event.seq)
              if (seq <= previous || seq > through) throw new Error("Unordered update events")
              previous = seq
              const target = position(event.message_seq ?? 0)
              if (target > 0) targets.add(target)
            }
            let messages: RecordValue[] = []
            if (targets.size) {
              if (!current(id)) break
              const snapshot = record(
                await input.request("/api/client/v2/sync/messages", {
                  conversations: [{ id, seqs: [...targets] }],
                }),
              )
              const item = rows(snapshot.conversations).find((item) => item.id === id)
              if (item?.error) break
              if (!item || item.deferred) throw new Error("Message update snapshot deferred")
              messages = rows(item.messages)
              for (const message of messages) {
                if (message.conversation_id !== id || !targets.delete(position(message.seq)))
                  throw new Error("Invalid update message")
              }
            }
            if (!current(id)) break
            await input.commit(id, messages, [...targets], through)
            after = through
          }
        }
      }),
    )
    const failed = results.find((result) => result.status === "rejected")
    if (failed?.status === "rejected") throw failed.reason
  }
}
