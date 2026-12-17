import * as React from "react"
import type { ConversationPanelMessage } from "@/components/conversation-panel"
import type { ClientConversation } from "@/lib/client-data-api"
import { useClientData } from "@/lib/client-data-context"
export function useActiveHistory(
  activeConversation: ClientConversation | null
) {
  const {
    getConversationMessageState,
    focusConversationMessage,
    markConversationRead,
    ensureConversationMessages,
    compactConversationMessages,
    loadBeforeConversationMessages,
    loadAfterConversationMessages,
    returnToLatestConversationMessages,
    consumeConversationMessageFocus,
  } = useClientData()
  const activeConversationId = activeConversation?.id ?? ""
  const compactActiveConversationMessages = React.useCallback(() => {
    compactConversationMessages(activeConversationId)
  }, [activeConversationId, compactConversationMessages])
  const activeMessageState = activeConversationId
    ? getConversationMessageState(activeConversationId)
    : undefined
  const historyLoading = Boolean(
    activeConversation &&
    activeMessageState &&
    !activeMessageState.loaded &&
    !activeMessageState.error
  )
  const locateReplyMessage = React.useCallback(
    (message: ConversationPanelMessage) => {
      if (!message.replyTo) return
      const source = getConversationMessageState(
        activeConversationId
      ).messages.find((item) => item.id === message.id)
      void focusConversationMessage(activeConversationId, {
        messageId: message.replyTo.id,
        seq: source?.replyTo?.seq,
        beforeSeq: source && source.seq > 0 ? source.seq : undefined,
      })
    },
    [
      activeConversationId,
      focusConversationMessage,
      getConversationMessageState,
    ]
  )
  const activeHistoryNavigation = React.useMemo(
    () =>
      activeMessageState
        ? {
            focus: activeMessageState.focus,
            onLocateReplyMessage: locateReplyMessage,
            loadingAfter: activeMessageState.loadingAfter,
            hasMoreAfter: activeMessageState.page?.hasMoreAfter,
            onFocusHandled: (requestKey: number) =>
              consumeConversationMessageFocus(activeConversationId, requestKey),
            onLoadAfterMessages: () =>
              loadAfterConversationMessages(activeConversationId),
            onReturnToLatest: () =>
              returnToLatestConversationMessages(activeConversationId),
            pendingLatestMessageCount:
              activeMessageState.pendingLatestMessageCount,
            viewMode: activeMessageState.viewMode,
          }
        : undefined,
    [
      activeConversationId,
      activeMessageState,
      consumeConversationMessageFocus,
      locateReplyMessage,
      loadAfterConversationMessages,
      returnToLatestConversationMessages,
    ]
  )
  React.useEffect(() => {
    if (
      !activeConversationId ||
      activeMessageState?.loaded ||
      activeMessageState?.loading ||
      activeMessageState?.error
    ) {
      return
    }

    let active = true
    queueMicrotask(() => {
      if (active) ensureConversationMessages(activeConversationId)
    })
    return () => {
      active = false
    }
  }, [
    activeConversationId,
    activeMessageState?.error,
    activeMessageState?.loaded,
    activeMessageState?.loading,
    ensureConversationMessages,
  ])
  const visibleSeq = activeMessageState?.page?.newestSeq
  const hasGap = activeMessageState?.page?.hasMoreAfter
  const activeConversationHasUnreadProgress = Boolean(
    activeConversation &&
    (activeConversation.unreadCount > 0 ||
      activeConversation.lastReadSeq < activeConversation.lastMessageSeq)
  )
  React.useEffect(() => {
    if (
      !activeConversationId ||
      !activeConversationHasUnreadProgress ||
      !visibleSeq ||
      hasGap ||
      activeMessageState?.viewMode === "history"
    )
      return
    const markVisibleRead = () => {
      if (document.visibilityState === "visible")
        void markConversationRead(activeConversationId, {
          upToSeq: visibleSeq,
        }).catch(() => undefined)
    }
    markVisibleRead()
    document.addEventListener("visibilitychange", markVisibleRead)
    return () =>
      document.removeEventListener("visibilitychange", markVisibleRead)
  }, [
    activeConversationId,
    activeConversationHasUnreadProgress,
    visibleSeq,
    hasGap,
    activeMessageState?.viewMode,
    markConversationRead,
  ])
  const loadBeforeMessages = React.useCallback(() => {
    if (!activeConversationId) {
      return
    }

    loadBeforeConversationMessages(activeConversationId)
  }, [activeConversationId, loadBeforeConversationMessages])
  return {
    activeMessageState,
    activeHistoryNavigation,
    historyLoading,
    compactActiveConversationMessages,
    loadBeforeMessages,
  }
}
