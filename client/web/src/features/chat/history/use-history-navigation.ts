import * as React from "react"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import {
  useClientData,
  type ClientConversationMessageState,
} from "@/lib/client-data-context"
export function useHistoryNavigation(
  activeConversationId: string,
  activeMessageState: ClientConversationMessageState | undefined
) {
  const {
    getConversationMessageState,
    focusConversationMessage,
    consumeConversationMessageFocus,
    loadAfterConversationMessages,
    returnToLatestConversationMessages,
  } = useClientData()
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
  return React.useMemo(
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
}
