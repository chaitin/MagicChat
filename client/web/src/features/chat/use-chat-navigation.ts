import * as React from "react"
import { useNavigate, useParams } from "react-router"
import { toast } from "sonner"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
import type { DirectorySearchItem } from "@/lib/local-search"
import {
  clearLastConversationId,
  readLastConversationId,
  writeLastConversationId,
} from "@/lib/last-conversation"
import type {
  ClientMessageSearchResult,
  ClientConversation,
} from "@/lib/client-data-api"
import type { useConversationDrafts } from "@/hooks/use-conversation-drafts"
import { useClientData } from "@/lib/client-data-context"
import { useTopics } from "@/features/topics/use-topics"
type DirectoryConversationActions = {
  joinGroupConversation: (groupId: string) => Promise<ClientConversation>
  openAppConversation: (appId: string) => Promise<ClientConversation>
  openDirectConversation: (userId: string) => Promise<ClientConversation>
  restoreConversation: (conversationId: string) => Promise<ClientConversation>
}

function openDirectoryItemConversation(
  item: DirectorySearchItem,
  actions: DirectoryConversationActions
) {
  if (item.type === "user") {
    return actions.openDirectConversation(item.id)
  }
  if (item.type === "app") {
    return actions.openAppConversation(item.id)
  }
  return item.joined
    ? actions.restoreConversation(item.id)
    : actions.joinGroupConversation(item.id)
}

function getDirectoryItemOpenError(item: DirectorySearchItem) {
  if (item.type === "user") {
    return "无法发起单聊"
  }
  if (item.type === "app") {
    return "无法发起应用会话"
  }
  return item.joined ? "无法打开群聊" : "无法加入群聊"
}
export function useChatNavigation(
  {
    flushDrafts,
    clearConversationDraft,
  }: Pick<
    ReturnType<typeof useConversationDrafts>,
    "flushDrafts" | "clearConversationDraft"
  >,
  openTopicDrawer: (id: string) => void
) {
  const {
    me,
    getConversation,
    openAppConversation,
    openDirectConversation,
    joinGroupConversation,
    restoreConversation,
    focusConversationMessage,
    createGroupConversation,
    dismissConversation,
  } = useClientData()
  const { getConversationTopic } = useTopics()
  const navigate = useNavigate()
  const { conversationId } = useParams<{ conversationId?: string }>()
  const requestedConversationId = conversationId ?? ""
  const storedConversationId = React.useMemo(
    () => (requestedConversationId ? "" : readLastConversationId(me.id)),
    [me.id, requestedConversationId]
  )
  const storedConversation = storedConversationId
    ? getConversation(storedConversationId)
    : null
  const resolvedConversationId =
    requestedConversationId || storedConversation?.id || ""

  const activeConversation = React.useMemo(
    () =>
      resolvedConversationId ? getConversation(resolvedConversationId) : null,
    [getConversation, resolvedConversationId]
  )

  const activeConversationId = activeConversation?.id ?? ""
  React.useEffect(() => {
    if (requestedConversationId || !storedConversationId) {
      return
    }

    if (!storedConversation) {
      clearLastConversationId(me.id)
      return
    }

    navigate(`/chat/${encodeURIComponent(storedConversation.id)}`, {
      replace: true,
    })
  }, [
    me.id,
    navigate,
    requestedConversationId,
    storedConversation,
    storedConversationId,
  ])

  React.useEffect(() => {
    if (activeConversationId) {
      writeLastConversationId(me.id, activeConversationId)
    }
  }, [activeConversationId, me.id])
  function selectConversation(conversationId: string) {
    flushDrafts()
    navigate(`/chat/${encodeURIComponent(conversationId)}`, { replace: true })
  }

  async function selectDirectoryItem(item: DirectorySearchItem) {
    try {
      const conversation = await openDirectoryItemConversation(item, {
        joinGroupConversation,
        openAppConversation,
        openDirectConversation,
        restoreConversation,
      })
      if (conversation) {
        selectConversation(conversation.id)
      }
    } catch {
      toast.error(getDirectoryItemOpenError(item))
    }
  }

  async function selectMessageSearchResult({
    conversation,
    message,
  }: ClientMessageSearchResult) {
    try {
      const existing = getConversation(conversation.id)
      const target = { messageId: message.id, seq: message.seq }
      if (
        conversation.type === "topic" &&
        (!existing || existing.topic?.archived)
      ) {
        const detail = await getConversationTopic(conversation.id)
        const parentId = detail.parentConversation.id
        if (!getConversation(parentId)) await restoreConversation(parentId)
        selectConversation(parentId)
        openTopicDrawer(detail.conversation.id)
        await focusConversationMessage(detail.conversation.id, target)
        return
      }
      const destination =
        existing ?? (await restoreConversation(conversation.id))
      selectConversation(destination.id)
      await focusConversationMessage(destination.id, target)
    } catch (error) {
      toast.error(getClientDataErrorMessage(error, "无法打开搜索结果"))
    }
  }

  async function deleteConversation(conversationId: string) {
    await dismissConversation(conversationId)
    clearConversationDraft(conversationId)
    if (readLastConversationId(me.id) === conversationId) {
      clearLastConversationId(me.id)
    }
    if (activeConversationId === conversationId) {
      navigate("/chat", { replace: true })
    }
  }

  async function startGroupConversation(
    name: string,
    memberIds: string[],
    appIds: string[]
  ) {
    const conversation = await createGroupConversation(name, memberIds, appIds)
    flushDrafts()
    navigate(`/chat/${encodeURIComponent(conversation.id)}`)
  }
  return {
    activeConversation,
    activeConversationId,
    selectConversation,
    selectDirectoryItem,
    selectMessageSearchResult,
    deleteConversation,
    startGroupConversation,
  }
}
