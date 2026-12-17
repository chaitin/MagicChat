import * as React from "react"
import { toast } from "sonner"
import { useClientData } from "@/lib/client-data-context"
import type { ConversationPanelMessage } from "@/components/conversation-panel"
import type { ConversationDraftMention } from "@/lib/conversation-drafts"
import type { useConversationDrafts } from "@/hooks/use-conversation-drafts"
import type { useChatPresentation } from "./use-chat-presentation"
import { formatConversationMessageSummary } from "@/lib/conversation-message-presenter"
export function usePanelActions(
  activeConversationId: string,
  updateConversationDraft: ReturnType<
    typeof useConversationDrafts
  >["updateConversationDraft"],
  activeMentionLabelResolverRef: ReturnType<
    typeof useChatPresentation
  >["activeMentionLabelResolverRef"]
) {
  const { revokeConversationMessage, setMessageReaction, respondToChoice } =
    useClientData()
  const setDraft = React.useCallback(
    (nextDraft: string, nextMentions: ConversationDraftMention[]) => {
      updateConversationDraft(activeConversationId, (currentDraft) => ({
        ...currentDraft,
        mentions: nextMentions,
        text: nextDraft,
      }))
    },
    [activeConversationId, updateConversationDraft]
  )

  const clearReplyTarget = React.useCallback(() => {
    updateConversationDraft(activeConversationId, (currentDraft) => ({
      ...currentDraft,
      replyTarget: null,
    }))
  }, [activeConversationId, updateConversationDraft])

  const replyToMessage = React.useCallback(
    (message: ConversationPanelMessage) => {
      updateConversationDraft(activeConversationId, (currentDraft) => ({
        ...currentDraft,
        replyTarget: {
          id: message.id,
          author: message.author,
          summary: formatConversationMessageSummary(
            message.body,
            activeMentionLabelResolverRef.current
          ),
        },
      }))
    },
    [
      activeConversationId,
      updateConversationDraft,
      activeMentionLabelResolverRef,
    ]
  )

  const revokeMessage = React.useCallback(
    (message: ConversationPanelMessage) => {
      if (!activeConversationId || !message.canRevoke) {
        return
      }

      void revokeConversationMessage(activeConversationId, message.id).catch(
        () => {
          toast.error("撤回消息失败")
        }
      )
    },
    [activeConversationId, revokeConversationMessage]
  )

  const updateMessageReaction = React.useCallback(
    async (
      message: ConversationPanelMessage,
      text: string,
      reacted: boolean
    ) => {
      await setMessageReaction(activeConversationId, message.id, text, reacted)
    },
    [activeConversationId, setMessageReaction]
  )
  const respondToActiveChoice = React.useCallback(
    (message: ConversationPanelMessage, optionIds: string[]) =>
      respondToChoice(activeConversationId, message.id, optionIds),
    [activeConversationId, respondToChoice]
  )
  return {
    setDraft,
    clearReplyTarget,
    replyToMessage,
    revokeMessage,
    updateMessageReaction,
    respondToActiveChoice,
  }
}
