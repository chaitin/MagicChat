import * as React from "react"
import { conversationMessageRetentionLimit } from "@/lib/client-data-state"
import type { ClientConversationMessageFocus } from "@/lib/client-data-context"
import { MESSAGE_HIGHLIGHT_DURATION_MS } from "@/components/conversation/use-message-highlight"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import {
  type ScrollSnapshot,
  createScrollSnapshot,
  findMessageElement,
  getAppendedMessages,
  isNearBottom,
  restoreScrollPositionAfterPrepend,
  scrollToBottom,
} from "./scroll-anchor"
export type ConversationHistoryNavigation = {
  hasMoreAfter?: boolean
  focus: ClientConversationMessageFocus | null
  loadingAfter: boolean
  onFocusHandled: (requestKey: number) => void
  onLocateReplyMessage?: (message: ConversationPanelMessage) => void
  onLoadAfterMessages: () => void
  onReturnToLatest: () => void
  pendingLatestMessageCount: number
  viewMode: "latest" | "history"
}
const historyRetentionMs = 3 * 60 * 1000
export function useHistoryScroll({
  conversationId,
  loadingBefore,
  messages,
  selectionActive,
  onCompactMessages,
  onRegisterMessageView,
  onLoadBeforeMessages,
  navigation,
}: {
  conversationId: string
  loadingBefore: boolean
  messages: ConversationPanelMessage[]
  selectionActive?: boolean
  onCompactMessages: () => void
  onRegisterMessageView: (id: string) => () => void
  onLoadBeforeMessages: () => void
  navigation?: ConversationHistoryNavigation
}) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const contentResizeObserverRef = React.useRef<ResizeObserver | null>(null)
  const nearBottomRef = React.useRef(true)
  const previousConversationIdRef = React.useRef<string | null>(null)
  const previousFirstMessageIdRef = React.useRef<string | null>(null)
  const previousLastMessageIdRef = React.useRef<string | null>(null)
  const previousMessagesLengthRef = React.useRef(0)
  const beforeLoadSnapshotRef = React.useRef<ScrollSnapshot | null>(null)
  const previousLoadingBeforeRef = React.useRef(loadingBefore)
  const previousLoadingAfterRef = React.useRef(
    navigation?.loadingAfter ?? false
  )
  const historyLoadStartFirstMessageIdRef = React.useRef<string | null>(
    loadingBefore ? (messages[0]?.id ?? null) : null
  )
  const lastHistoryLoadedAtRef = React.useRef(0)
  const onCompactMessagesRef = React.useRef(onCompactMessages)
  const [viewportNearBottom, setViewportNearBottom] = React.useState(true)
  const [pendingNewMessageCount, setPendingNewMessageCount] = React.useState(0)
  const [highlightedMessage, setHighlightedMessage] = React.useState<{
    messageId: string
    requestKey: number
  } | null>(null)
  const handledFocusRequestKeyRef = React.useRef(0)
  const highlightTimeoutRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    onCompactMessagesRef.current = onCompactMessages
  }, [onCompactMessages])

  React.useEffect(
    () => onRegisterMessageView(conversationId),
    [conversationId, onRegisterMessageView]
  )

  React.useEffect(
    () => () => {
      onCompactMessagesRef.current()
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current)
      }
    },
    []
  )

  React.useEffect(() => {
    const wasLoadingBefore = previousLoadingBeforeRef.current
    if (!wasLoadingBefore && loadingBefore) {
      historyLoadStartFirstMessageIdRef.current = messages[0]?.id ?? null
    } else if (wasLoadingBefore && !loadingBefore) {
      const firstMessageId = messages[0]?.id ?? null
      if (firstMessageId !== historyLoadStartFirstMessageIdRef.current) {
        lastHistoryLoadedAtRef.current = Date.now()
      }
      historyLoadStartFirstMessageIdRef.current = null
    }
    previousLoadingBeforeRef.current = loadingBefore
  }, [loadingBefore, messages])

  React.useEffect(() => {
    if (
      messages.length <= conversationMessageRetentionLimit ||
      !viewportNearBottom ||
      loadingBefore ||
      selectionActive
    ) {
      return
    }

    const remainingProtectionMs = Math.max(
      lastHistoryLoadedAtRef.current + historyRetentionMs - Date.now(),
      0
    )
    if (remainingProtectionMs === 0) {
      onCompactMessages()
      return
    }

    const timeout = window.setTimeout(() => {
      if (nearBottomRef.current) {
        onCompactMessagesRef.current()
      }
    }, remainingProtectionMs)
    return () => window.clearTimeout(timeout)
  }, [
    loadingBefore,
    selectionActive,
    messages.length,
    onCompactMessages,
    viewportNearBottom,
  ])

  const setHistoryContentRef = React.useCallback(
    (content: HTMLDivElement | null) => {
      contentResizeObserverRef.current?.disconnect()
      contentResizeObserverRef.current = null

      if (!content) {
        return
      }

      const observer = new ResizeObserver(() => {
        const viewport = viewportRef.current
        if (!viewport || !nearBottomRef.current) {
          return
        }

        scrollToBottom(viewport)
      })
      observer.observe(content)
      contentResizeObserverRef.current = observer
    },
    []
  )

  React.useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) {
      return
    }

    const firstMessageId = messages[0]?.id ?? null
    const lastMessageId = messages[messages.length - 1]?.id ?? null
    const previousConversationId = previousConversationIdRef.current
    const previousFirstMessageId = previousFirstMessageIdRef.current
    const previousLastMessageId = previousLastMessageIdRef.current
    const previousMessagesLength = previousMessagesLengthRef.current
    const changedConversation = previousConversationId !== conversationId
    const loadingAfter = navigation?.loadingAfter ?? false
    const completedLoadingAfter =
      previousLoadingAfterRef.current && !loadingAfter

    if (changedConversation) {
      scrollToBottom(viewport)
      nearBottomRef.current = true
      setViewportNearBottom(true)
      beforeLoadSnapshotRef.current = null
      setPendingNewMessageCount(0)
    } else {
      if (
        firstMessageId &&
        previousFirstMessageId &&
        firstMessageId !== previousFirstMessageId &&
        beforeLoadSnapshotRef.current
      ) {
        restoreScrollPositionAfterPrepend(
          viewport,
          beforeLoadSnapshotRef.current
        )
        const nearBottom = isNearBottom(viewport)
        nearBottomRef.current = nearBottom
        setViewportNearBottom(nearBottom)
        beforeLoadSnapshotRef.current = null
      }

      if (
        !completedLoadingAfter &&
        lastMessageId &&
        previousLastMessageId !== lastMessageId &&
        messages.length >= previousMessagesLength
      ) {
        const appendedMessages = getAppendedMessages(
          messages,
          previousLastMessageId,
          previousMessagesLength
        )
        const shouldFollowLatest =
          navigation?.viewMode !== "history" &&
          (nearBottomRef.current ||
            appendedMessages.some((message) => message.role === "me"))

        if (shouldFollowLatest) {
          scrollToBottom(viewport)
          nearBottomRef.current = true
          setViewportNearBottom(true)
          setPendingNewMessageCount(0)
        } else if (navigation?.viewMode !== "history") {
          const incomingMessageCount = appendedMessages.filter(
            (message) => message.role !== "me"
          ).length
          if (incomingMessageCount > 0) {
            setPendingNewMessageCount(
              (currentCount) => currentCount + incomingMessageCount
            )
          }
        }
      }
    }

    previousConversationIdRef.current = conversationId
    previousFirstMessageIdRef.current = firstMessageId
    previousLastMessageIdRef.current = lastMessageId
    previousMessagesLengthRef.current = messages.length
    previousLoadingAfterRef.current = loadingAfter
  }, [conversationId, messages, navigation?.loadingAfter, navigation?.viewMode])

  React.useLayoutEffect(() => {
    const focus = navigation?.focus
    const onFocusHandled = navigation?.onFocusHandled
    const viewport = viewportRef.current
    if (
      !focus ||
      !onFocusHandled ||
      !viewport ||
      handledFocusRequestKeyRef.current === focus.requestKey
    ) {
      return
    }
    const target = findMessageElement(viewport, focus.messageId)
    if (!target) {
      return
    }

    handledFocusRequestKeyRef.current = focus.requestKey
    target.scrollIntoView({ block: "center" })
    onFocusHandled(focus.requestKey)
    nearBottomRef.current = false
    setViewportNearBottom(false)
    setPendingNewMessageCount(0)
    setHighlightedMessage({
      messageId: focus.messageId,
      requestKey: focus.requestKey,
    })
    if (highlightTimeoutRef.current !== null) {
      window.clearTimeout(highlightTimeoutRef.current)
    }
    highlightTimeoutRef.current = window.setTimeout(() => {
      setHighlightedMessage(null)
      highlightTimeoutRef.current = null
    }, MESSAGE_HIGHLIGHT_DURATION_MS)
  }, [messages, navigation?.focus, navigation?.onFocusHandled])

  function handleViewportScroll(event: React.UIEvent<HTMLDivElement>) {
    const viewport = event.currentTarget
    const nearBottom = isNearBottom(viewport)

    nearBottomRef.current = nearBottom
    setViewportNearBottom((current) =>
      current === nearBottom ? current : nearBottom
    )
    if (nearBottom) {
      setPendingNewMessageCount((currentCount) =>
        currentCount === 0 ? currentCount : 0
      )
    }

    if (
      navigation?.viewMode === "history" &&
      nearBottom &&
      !navigation.loadingAfter
    ) {
      nearBottomRef.current = false
      setViewportNearBottom(false)
      navigation.onLoadAfterMessages()
    }

    if (loadingBefore) {
      const snapshot = beforeLoadSnapshotRef.current
      if (snapshot) {
        beforeLoadSnapshotRef.current = createScrollSnapshot(
          viewport,
          snapshot.anchorMessageId
        )
      }
      return
    }

    if (viewport.scrollTop > 80) {
      return
    }

    beforeLoadSnapshotRef.current = createScrollSnapshot(
      viewport,
      messages[0]?.id ?? null
    )
    onLoadBeforeMessages()
  }

  function handleJumpToLatest() {
    if (navigation?.viewMode === "history" || navigation?.hasMoreAfter) {
      navigation.onReturnToLatest()
      return
    }
    const viewport = viewportRef.current
    if (!viewport) {
      return
    }

    scrollToBottom(viewport)
    nearBottomRef.current = true
    setViewportNearBottom(true)
    setPendingNewMessageCount(0)
  }
  return {
    viewportRef,
    setHistoryContentRef,
    handleViewportScroll,
    handleJumpToLatest,
    highlightedMessage,
    pendingNewMessageCount,
  }
}
