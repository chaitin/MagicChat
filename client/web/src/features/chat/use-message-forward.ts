import * as React from "react"
import { toast } from "sonner"
import { useClientData } from "@/lib/client-data-context"
import { useMessageSelection } from "@/hooks/use-message-selection"
import { createClientMessageId } from "@/lib/message-id"
import type { ClientMessage } from "@/lib/client-data-api"
import type {
  ConversationPanelForwardMode,
  ConversationPanelMessage,
} from "@/components/conversation-panel"
type ForwardOperation = {
  clientForwardId: string
  messageIds: string[]
  mode: ConversationPanelForwardMode
  sourceConversationId: string
}
export function useMessageForward(
  activeConversationId: string,
  activeClientMessages: ClientMessage[],
  activeClientMessagesByIdRef: React.RefObject<Map<string, ClientMessage>>
) {
  const { forwardConversationMessages } = useClientData()
  const [forwardOperation, setForwardOperation] =
    React.useState<ForwardOperation | null>(null)
  const messageSelection = useMessageSelection(activeConversationId)
  const {
    maxSelectedMessages,
    selectedMessageIds,
    start: startSelectingMessage,
    toggle: toggleSelectedMessage,
  } = messageSelection
  const selectedForwardMessageIds = React.useMemo(
    () =>
      activeClientMessages.flatMap((message) =>
        selectedMessageIds.has(message.id) &&
        message.virtualType !== "topic_source" &&
        message.body.type !== "revoked" &&
        message.body.type !== "unsupported" &&
        message.body.type !== "system_event"
          ? [message.id]
          : []
      ),
    [activeClientMessages, selectedMessageIds]
  )
  const visibleMessageSelection = React.useMemo(
    () => ({
      active: messageSelection.active,
      selectedMessageIds: new Set(selectedForwardMessageIds),
    }),
    [messageSelection.active, selectedForwardMessageIds]
  )
  const openForwardOperation = React.useCallback(
    (messageIds: string[], mode: ConversationPanelForwardMode) => {
      if (!activeConversationId || messageIds.length === 0) {
        return
      }
      if (mode === "merged" && messageIds.length < 2) {
        return
      }

      setForwardOperation({
        clientForwardId: createClientMessageId(),
        messageIds,
        mode,
        sourceConversationId: activeConversationId,
      })
    },
    [activeConversationId]
  )

  const forwardSingleMessage = React.useCallback(
    (message: ConversationPanelMessage) => {
      const clientMessage = activeClientMessagesByIdRef.current.get(message.id)
      if (clientMessage) {
        openForwardOperation([clientMessage.id], "separate")
      }
    },
    [openForwardOperation, activeClientMessagesByIdRef]
  )

  const startMessageSelection = React.useCallback(
    (message: ConversationPanelMessage) => startSelectingMessage(message.id),
    [startSelectingMessage]
  )

  const toggleSelectableMessage = React.useCallback(
    (messageId: string) => {
      const selected = selectedMessageIds.has(messageId)
      if (!selected && selectedMessageIds.size >= maxSelectedMessages) {
        toast.warning(`一次最多选择 ${maxSelectedMessages} 条消息`)
        return
      }
      toggleSelectedMessage(messageId)
    },
    [maxSelectedMessages, selectedMessageIds, toggleSelectedMessage]
  )
  const toggleMessageSelection = React.useCallback(
    (message: ConversationPanelMessage) => toggleSelectableMessage(message.id),
    [toggleSelectableMessage]
  )

  const forwardSelectedMessages = React.useCallback(
    (mode: ConversationPanelForwardMode) => {
      openForwardOperation(selectedForwardMessageIds, mode)
    },
    [openForwardOperation, selectedForwardMessageIds]
  )

  async function submitForwardOperation(targetConversationIds: string[]) {
    if (!forwardOperation) {
      throw new Error("转发操作不存在")
    }
    return forwardConversationMessages({
      ...forwardOperation,
      targetConversationIds,
    })
  }
  return {
    forwardOperation,
    setForwardOperation,
    messageSelection,
    visibleMessageSelection,
    forwardSingleMessage,
    forwardSelectedMessages,
    startMessageSelection,
    toggleMessageSelection,
    submitForwardOperation,
  }
}
