import { useCallback, useEffect, useState } from "react"
import type { SDKClient } from "@/adapters/sdk/contracts"
import type { ClientConversation, ClientMessage } from "@/core/models"
import { useConversationReadSync } from "../use-conversation-read-sync"
import { visibleReadSeq } from "./history"

export function useChatReceipts(
  api: Pick<SDKClient["conversations"], "watchUnreadSummary" | "markRead">,
  conversation: ClientConversation,
  messages: ClientMessage[],
  visible: ReadonlySet<string>,
  canMark: boolean,
) {
  const [unmuted, setUnmuted] = useState(0)
  useEffect(() => api.watchUnreadSummary((summary) => setUnmuted(summary.unmuted)), [api])
  const markRead = useCallback((seq: number) => api.markRead(conversation.id, seq), [api, conversation.id])
  useConversationReadSync({
    conversation,
    conversationId: conversation.id,
    isFocused: canMark,
    markRead,
    messages,
    visibleThrough: visibleReadSeq(messages, visible),
  })
  return Math.max(
    0,
    unmuted - (conversation.notificationMuted || conversation.topic?.archived ? 0 : conversation.unreadCount),
  )
}
