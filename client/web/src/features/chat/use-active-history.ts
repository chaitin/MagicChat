import * as React from "react"
import { useHistoryNavigation } from "./history/use-history-navigation"
import type { ClientConversation } from "@/lib/client-data-api"
import { useClientData } from "@/lib/client-data-context"
export function useActiveHistory(
  activeConversation: ClientConversation | null
) {
  const {
    getConversationMessageState,
    markConversationRead,
    ensureConversationMessages,
    compactConversationMessages,
    loadBeforeConversationMessages,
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
  const activeHistoryNavigation = useHistoryNavigation(
    activeConversationId,
    activeMessageState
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
  const hasGap =
    activeMessageState?.page?.hasMoreAfter || activeMessageState?.syncPending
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
