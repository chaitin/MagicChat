import type { Call, JsonObject } from './common/types.js'
import { createDraftSessions, type DraftSnapshot, type DraftVersion } from './draft-session.js'
import { projectMessage, type Message } from './messages/model.js'
import type { openChannel } from './common/channel.js'

export function draftsAPI(
  call: Call,
  { lifetime, draftIO, onDrain }: Awaited<ReturnType<typeof openChannel>>,
) {
  const store = {
    snapshot: (conversationId: string) => call<DraftSnapshot | null>('drafts.snapshot', { conversationId }),
    saveVersion: (conversationId: string, body: JsonObject) =>
      call<DraftVersion>('drafts.saveVersion', { conversationId, body }),
    list: () => call<Record<string, JsonObject>>('drafts.list', {}),
    get: (conversationId: string) => call<JsonObject | null>('drafts.get', { conversationId }),
    save: (conversationId: string, body: JsonObject) => call<void>('drafts.save', { conversationId, body }),
    clear: (conversationId: string) => call<void>('drafts.clear', { conversationId }),
  }
  const writer = {
    snapshot: (conversationId: string) => draftIO<DraftSnapshot | null>('drafts.snapshot', { conversationId }),
    saveVersion: (conversationId: string, body: JsonObject, expectedRevision?: number) =>
      draftIO<DraftVersion>('drafts.saveVersion', { conversationId, body, expectedRevision }),
    follow: (
      conversationId: string,
      expectedRevision: number,
      previousFollowing: JsonObject | null,
      body: JsonObject | null,
    ) =>
      draftIO<DraftVersion>('drafts.saveVersion', {
        conversationId,
        expectedRevision,
        previousFollowing,
        body,
      }),
    clear: (conversationId: string) => draftIO<void>('drafts.clear', { conversationId }),
  }
  const { open, bind, flushAll, drain, observe, recover, prepareHandoff } = createDraftSessions(
    writer,
    (conversationId, body, consumeDraft, replyToMessageId) =>
      call<Message>('messages.sendWithDraft', {
        conversationId,
        body,
        consumeDraft,
        replyToMessageId,
        requireDraft: true,
      }).then(projectMessage),
    lifetime,
  )
  onDrain(drain)
  return { api: { ...store, open, bind, flushAll }, recovery: { observe, recover }, prepareHandoff }
}
