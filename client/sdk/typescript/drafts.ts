import type { Call, JsonObject } from './common/types.js'

export function draftsAPI(call: Call) {
  return {
    list: () => call<Record<string, JsonObject>>('drafts.list', {}),
    get: (conversationId: string) => call<JsonObject | null>('drafts.get', { conversationId }),
    save: (conversationId: string, body: JsonObject) => call<void>('drafts.save', { conversationId, body }),
    clear: (conversationId: string) => call<void>('drafts.clear', { conversationId }),
  }
}
