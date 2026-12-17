import * as React from "react"
import { useSdk } from "@/sdk/context"
import { normalizeConversationRemovedEventPayload } from "@/lib/client-data-api"
import { useRealtime } from "@/lib/realtime-context"

export function TopicRemovalSync({
  conversationId,
  onRemoved,
  parentConversationId,
}: {
  conversationId: string
  onRemoved: () => void
  parentConversationId?: string
}) {
  const { subscribeRealtimeEvent } = useRealtime()
  const sdk = useSdk()

  React.useEffect(() => {
    if (sdk) {
      return sdk.client.subscribe((event) => {
        if (
          event.name === "conversations.changed" &&
          event.data.removed.some(
            (id) => id === conversationId || id === parentConversationId
          )
        ) {
          onRemoved()
        }
      })
    }
    return subscribeRealtimeEvent("conversation.removed", (payload) => {
      try {
        const event = normalizeConversationRemovedEventPayload(payload)
        if (
          event.conversationId === conversationId ||
          event.conversationId === parentConversationId
        ) {
          onRemoved()
        }
      } catch {
        // Ignore malformed realtime events. The websocket remains usable.
      }
    })
  }, [
    conversationId,
    onRemoved,
    parentConversationId,
    sdk,
    subscribeRealtimeEvent,
  ])

  return null
}
