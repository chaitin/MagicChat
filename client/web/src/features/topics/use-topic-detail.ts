import * as React from "react"
import { toast } from "sonner"
import { useTopics } from "@/features/topics/use-topics"
import { type ClientTopicDetail } from "@/lib/client-data-api"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
import { useClientData } from "@/lib/client-data-context"

export function useTopicDetail(conversationId: string, open: boolean) {
  const {
    getConversation,
    getConversationMessageState,
    ensureConversationMessages,
    refreshConversations,
    updateMessageTopic,
  } = useClientData()
  const [detail, setDetail] = React.useState<
    (ClientTopicDetail & { permissionsRevision?: number }) | null
  >(null)
  const [error, setError] = React.useState("")
  const [loading, setLoading] = React.useState(Boolean(open && conversationId))
  const [mutating, setMutating] = React.useState(false)
  const [archiveConfirmOpen, setArchiveConfirmOpen] = React.useState(false)
  const {
    getConversationTopic,
    participateConversationTopic,
    archiveConversationTopic,
  } = useTopics()
  const parentRevision = detail
    ? getConversation(detail.parentConversation.id)?.entityRevision
    : undefined
  React.useEffect(() => {
    if (!open || !conversationId) {
      return
    }
    let active = true
    void getConversationTopic(conversationId)
      .then((value) => {
        if (!active) return
        setDetail({ ...value, permissionsRevision: parentRevision })
        ensureConversationMessages(value.conversation.id)
      })
      .catch((requestError) => {
        if (active) {
          setError(getClientDataErrorMessage(requestError, "加载话题失败"))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [
    conversationId,
    ensureConversationMessages,
    open,
    parentRevision,
    getConversationTopic,
  ])

  const detailConversation = detail?.conversation ?? null
  const listedConversation = detailConversation
    ? getConversation(detailConversation.id)
    : null
  const parentMessageState = detail
    ? getConversationMessageState(detail.parentConversation.id)
    : undefined
  const parentSourceTopic = parentMessageState?.messages.find(
    (message) => message.id === detail?.sourceMessage.id
  )?.topic
  const baseConversation = listedConversation ?? detailConversation
  const synchronizedArchived =
    listedConversation?.topic?.archived ??
    parentSourceTopic?.archived ??
    detailConversation?.topic?.archived ??
    false
  const conversation = React.useMemo(() => {
    if (
      baseConversation?.topic &&
      baseConversation.topic.archived !== synchronizedArchived
    ) {
      return {
        ...baseConversation,
        topic: { ...baseConversation.topic, archived: synchronizedArchived },
      }
    }
    return baseConversation
  }, [baseConversation, synchronizedArchived])
  async function participate() {
    if (!detail || mutating) return
    const targetConversationId = detail.conversation.id
    setMutating(true)
    try {
      const nextConversation =
        await participateConversationTopic(targetConversationId)
      setDetail({
        ...detail,
        canParticipate: false,
        conversation: nextConversation,
      })
      toast.success("已参与话题")
      void refreshConversations().catch(() => undefined)
    } catch (requestError) {
      toast.error(getClientDataErrorMessage(requestError, "参与话题失败"))
    } finally {
      setMutating(false)
    }
  }

  async function archive() {
    if (!detail || mutating) return
    const targetConversationId = detail.conversation.id
    setMutating(true)
    try {
      const nextConversation =
        await archiveConversationTopic(targetConversationId)
      setDetail({
        ...detail,
        canArchive: false,
        canParticipate: false,
        conversation: nextConversation,
      })
      updateMessageTopic?.(
        detail.parentConversation.id,
        detail.sourceMessage.id,
        { archived: true, conversationId: targetConversationId }
      )
      setArchiveConfirmOpen(false)
      toast.success("话题已关闭")
      void refreshConversations().catch(() => undefined)
    } catch (requestError) {
      toast.error(getClientDataErrorMessage(requestError, "关闭话题失败"))
    } finally {
      setMutating(false)
    }
  }
  return {
    conversation,
    detail,
    loading,
    error,
    parentRevision,
    mutating,
    participate,
    archive,
    archiveConfirmOpen,
    setArchiveConfirmOpen,
  }
}
