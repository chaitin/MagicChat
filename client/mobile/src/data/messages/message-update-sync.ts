import type { AuthenticatedTarget } from "@/core/server-target"
import { createProtectedApiClient } from "@/data/protected-api-client"
import { normalizeClientMessage } from "@/data/messages/message-normalizer"
import {
  listMeetingCardConversations,
  readMessageEventCursor,
} from "@/data/messages/message-cache-store"
import { messageManager } from "@/data/messages/message-manager"
import { replayMessageUpdates } from "../../../../shared/message-update-replay"
import { createAuthenticatedScopeKey } from "@/data/server-key"

const cursors = new Map<string, number>()

export async function synchronizeMeetingCardUpdates(
  target: AuthenticatedTarget,
  allowedIds: string[],
  isCurrent: () => boolean = () => true,
) {
  const generation = messageManager.getCacheGeneration()
  const allowed = new Set(allowedIds)
  const ids = [
    ...new Set([
      ...(await listMeetingCardConversations(target)),
      ...messageManager.runtimeMeetingConversationIds(target),
    ]),
  ].filter((id) => allowed.has(id))
  const key = (id: string) => JSON.stringify([createAuthenticatedScopeKey(target), generation, id])
  const client = createProtectedApiClient(target)
  await replayMessageUpdates({
    conversationIds: ids,
    request: (path, body) =>
      client.request(path, {
        method: body ? "POST" : "GET",
        ...(body
          ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
          : {}),
        errorMessage: "同步会议卡片失败",
      }),
    cursor: async (id) =>
      Math.max(cursors.get(key(id)) ?? 0, await readMessageEventCursor(target, id)),
    isCurrent: () => isCurrent() && generation === messageManager.getCacheGeneration(),
    commit: async (id, rows, removed, through) => {
      await messageManager.commitEventPage(
        target,
        id,
        rows.map(normalizeClientMessage),
        removed,
        through,
      )
      cursors.set(key(id), through)
    },
  })
}
