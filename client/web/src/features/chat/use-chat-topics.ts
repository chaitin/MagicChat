import * as React from "react"
import { toast } from "sonner"
import { useClientData } from "@/lib/client-data-context"
import { useTopics } from "@/features/topics/use-topics"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
import type { ConversationPanelMessage } from "@/components/conversation-panel"
type CreateTopicOperation = {
  conversationId: string
  message: ConversationPanelMessage
}
export function useChatTopics() {
  const {
    refreshConversations,
    setForegroundConversationId,
    updateMessageTopic,
  } = useClientData()
  const { createConversationTopic } = useTopics()
  const [createTopicOperation, setCreateTopicOperation] =
    React.useState<CreateTopicOperation | null>(null)
  const [creatingTopic, setCreatingTopic] = React.useState(false)
  const [topicDrawerConversationId, setTopicDrawerConversationId] =
    React.useState("")
  React.useEffect(
    () => () => setForegroundConversationId?.(""),
    [setForegroundConversationId]
  )
  const openTopicDrawer = React.useCallback(
    (nextConversationId: string) => {
      setTopicDrawerConversationId(nextConversationId)
      setForegroundConversationId?.(nextConversationId)
    },
    [setForegroundConversationId]
  )
  const closeTopicDrawer = React.useCallback(() => {
    setTopicDrawerConversationId("")
    setForegroundConversationId?.("")
  }, [setForegroundConversationId])
  async function confirmCreateTopic() {
    if (!createTopicOperation || creatingTopic) {
      return
    }
    const operation = createTopicOperation
    setCreatingTopic(true)
    try {
      const result = await createConversationTopic(
        operation.conversationId,
        operation.message.id
      )
      updateMessageTopic?.(operation.conversationId, operation.message.id, {
        archived: Boolean(result.conversation.topic?.archived),
        conversationId: result.conversation.id,
      })
      setCreateTopicOperation(null)
      toast.success(result.created ? "话题已创建" : "已打开现有话题")
      openTopicDrawer(result.conversation.id)
      void refreshConversations().catch(() => undefined)
    } catch (error) {
      toast.error(getClientDataErrorMessage(error, "创建话题失败"))
    } finally {
      setCreatingTopic(false)
    }
  }
  return {
    topicDrawerConversationId,
    openTopicDrawer,
    closeTopicDrawer,
    requestCreateTopic: (
      conversationId: string,
      message: ConversationPanelMessage
    ) => setCreateTopicOperation({ conversationId, message }),
    confirmation: {
      open: Boolean(createTopicOperation),
      saving: creatingTopic,
      onConfirm: () => void confirmCreateTopic(),
      onOpenChange: (open: boolean) => {
        if (!open && !creatingTopic) setCreateTopicOperation(null)
      },
    },
  }
}
