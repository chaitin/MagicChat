import { createDraftSessions } from "../../sdk/typescript/draft-session.ts"
import type { Message } from "../../sdk/typescript/messages.ts"

// 仅替换磁盘和发件箱，编辑、版本核对、保存顺序使用真实 SDK 实现。
export function withDraftEditors<
  T extends {
    drafts: {
      get(id: string): Promise<Record<string, unknown> | null>
      saveVersion(id: string, body: Record<string, unknown>): Promise<{ revision: number }>
      clear(id: string): Promise<void>
      save(id: string, value: Record<string, unknown>): Promise<void>
    }
    messages: {
      send(value: {
        conversationId: string
        body: Record<string, unknown>
        consumeDraft: { revision: number }
        replyToMessageId?: string
      }): Promise<{ localId: number }>
    }
  },
>(client: T) {
  const { open, bind, flushAll } = createDraftSessions(
    {
      async snapshot(id) {
        const body = await client.drafts.get(id)
        return body ? { body, revision: 0 } : null
      },
      saveVersion: (id, body) => client.drafts.saveVersion(id, body),
      async follow(id, revision, _previous, body) {
        const saved = await client.drafts.get(id)
        if (saved?.review === "text") {
          const { following, ...original } = saved
          await client.drafts.save(id, body ? { ...original, following: body } : original)
          return { revision }
        }
        if (body) return client.drafts.saveVersion(id, body)
        await client.drafts.clear(id)
        return { revision: 0 }
      },
      clear: (id) => client.drafts.clear(id),
    },
    async (conversationId, body, consumeDraft, replyToMessageId) => {
      const row = await client.messages.send({
        conversationId,
        body,
        consumeDraft,
        ...(replyToMessageId ? { replyToMessageId } : {}),
      })
      return { ...row, draftConsumed: true } as Message
    },
    new AbortController().signal,
  )
  Object.assign(client.drafts, { open, bind, flushAll })
}
