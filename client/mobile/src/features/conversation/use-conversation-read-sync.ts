import { useEffect, useRef, useState } from "react"
import { AppState } from "react-native"

import type { ClientConversation, ClientMessage } from "@/core/models"
import { ConversationReadTracker } from "@/features/conversation/conversation-read-tracker"

const READ_SYNC_INTERVAL_MS = 20_000

type MarkConversationRead = (
  upToSeq: number
) => Promise<{ lastReadSeq: number }>

export function useConversationReadSync({
  conversation,
  conversationId,
  isFocused,
  markRead,
  messages,
  visibleThrough,
}: {
  conversation: ClientConversation | undefined
  conversationId: string
  isFocused: boolean
  markRead: MarkConversationRead
  messages: Pick<ClientMessage, "seq">[]
  visibleThrough?: number
}) {
  const [appIsActive, setAppIsActive] = useState(
    () => AppState.currentState === "active"
  )
  const appIsActiveRef = useRef(appIsActive)
  const readTrackerRef = useRef(new ConversationReadTracker())

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      const active = status === "active"
      appIsActiveRef.current = active
      setAppIsActive(active)
    })

    return () => subscription.remove()
  }, [])

  useEffect(() => {
    if (!conversation || visibleThrough === 0) return

    if (!isFocused || !appIsActiveRef.current) return

    function markLatestRead() {
      if (!appIsActiveRef.current) return

      const requestedSeq = readTrackerRef.current.nextRequest({
        conversationId,
        // SDK 模式只推进已在屏幕上出现的服务端消息，不能拿列表摘要或待发气泡代替。
        lastMessageSeq: visibleThrough ?? conversation!.lastMessageSeq,
        lastReadSeq: conversation!.lastReadSeq,
        newestLoadedSeq: visibleThrough ?? messages[0]?.seq ?? 0,
        unreadCount: visibleThrough === undefined ? conversation!.unreadCount : 0,
      })
      if (requestedSeq === null) return

      void markRead(requestedSeq)
        .then((result) => {
          readTrackerRef.current.confirm(conversationId, result.lastReadSeq)
        })
        .catch(() => {
          readTrackerRef.current.fail(conversationId, requestedSeq)
        })
    }

    markLatestRead()
    const interval = setInterval(markLatestRead, READ_SYNC_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [
    appIsActive,
    conversation,
    conversationId,
    isFocused,
    markRead,
    messages,
    visibleThrough,
  ])
}
