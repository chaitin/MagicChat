import { useCallback, type Dispatch, type SetStateAction } from "react"
import type { NavigateFunction } from "react-router"
import { useSdk } from "@/sdk/context"
import { cards } from "@/sdk/conversations"
import { groupActions } from "@/features/groups/groups"
import {
  type ClientConversation,
  ClientDataRequestError,
  createDirectConversation,
  openAppConversation as openWorkspaceApp,
} from "@/lib/client-data-api"
import type { ClientConversationMessageState } from "@/lib/client-data-context"
import { orderConversations } from "@/lib/client-data-state"

export function useConversationActions({
  workspace,
  handleError,
  navigate,
  setConversationMessageStates,
  setConversations,
  onConversationRemoved,
  onConversationUpserted,
}: {
  workspace: boolean
  handleError: (
    error: unknown,
    fallbackMessage: string
  ) => ClientDataRequestError
  navigate: NavigateFunction
  setConversationMessageStates: Dispatch<
    SetStateAction<Record<string, ClientConversationMessageState>>
  >
  setConversations: Dispatch<SetStateAction<ClientConversation[]>>
  onConversationRemoved?: (conversationId: string) => void
  onConversationUpserted?: (conversationId: string) => void
}) {
  const upsertConversation = useCallback(
    (conversation: ClientConversation) => {
      onConversationUpserted?.(conversation.id)
      setConversations((currentConversations) => {
        const currentConversation = currentConversations.find(
          (item) => item.id === conversation.id
        )
        const nextConversation = { ...conversation }
        if (currentConversation) {
          if (
            nextConversation.projects === undefined &&
            currentConversation.projects
          ) {
            nextConversation.projects = currentConversation.projects
          }
          if (nextConversation.notificationMuted === undefined) {
            nextConversation.notificationMuted =
              currentConversation.notificationMuted
          }
          if (nextConversation.pinned === undefined) {
            nextConversation.pinned = currentConversation.pinned
          }
        }

        return orderConversations([
          nextConversation,
          ...currentConversations.filter((item) => item.id !== conversation.id),
        ])
      })
    },
    [onConversationUpserted, setConversations]
  )

  const removeConversation = useCallback(
    (conversationId: string) => {
      onConversationRemoved?.(conversationId)
      setConversations((currentConversations) =>
        currentConversations.filter(
          (conversation) => conversation.id !== conversationId
        )
      )
      setConversationMessageStates((currentStates) => {
        const nextStates = { ...currentStates }
        delete nextStates[conversationId]

        return nextStates
      })
    },
    [onConversationRemoved, setConversationMessageStates, setConversations]
  )

  const sdk = useSdk()
  const requireClient = useCallback(() => {
    if (!sdk) throw new ClientDataRequestError("请在聊天主窗口操作")
    return sdk.client
  }, [sdk])
  const readCard = useCallback(
    async (id: string) => {
      const row = await requireClient().conversations.get(id, { refresh: true })
      if (!row) throw new ClientDataRequestError("会话暂不可用")
      return cards([row])[0]
    },
    [requireClient]
  )

  // 独立工作区的资料卡仍可发起会话，但不打开聊天库。
  const openConversation = useCallback(
    async (
      target:
        { type: "direct"; userId: string } | { type: "app"; appId: string }
    ) => {
      try {
        let conversation: ClientConversation
        if (workspace) {
          conversation =
            target.type === "direct"
              ? await createDirectConversation(target.userId)
              : await openWorkspaceApp(target.appId)
        } else {
          const { id } = await requireClient().conversations.create(target)
          conversation = await readCard(id)
        }
        upsertConversation(conversation)
        return conversation
      } catch (error) {
        throw handleError(
          error,
          target.type === "direct" ? "创建一对一会话失败" : "创建应用会话失败"
        )
      }
    },
    [workspace, requireClient, readCard, upsertConversation, handleError]
  )
  const openDirectConversation = useCallback(
    (userId: string) => openConversation({ type: "direct", userId }),
    [openConversation]
  )
  const openAppConversation = useCallback(
    (appId: string) => openConversation({ type: "app", appId }),
    [openConversation]
  )
  const restoreConversation = useCallback(
    async (id: string) => {
      try {
        await requireClient().conversations.restore(id)
        const conversation = await readCard(id)
        upsertConversation(conversation)
        return conversation
      } catch (error) {
        throw handleError(error, "恢复对话失败")
      }
    },
    [requireClient, readCard, upsertConversation, handleError]
  )
  const revokeConversationMessage = useCallback(
    async (conversationId: string, messageId: string) => {
      try {
        await requireClient().messages.revoke(conversationId, messageId)
      } catch (error) {
        throw handleError(error, "撤回消息失败")
      }
    },
    [requireClient, handleError]
  )
  return {
    openAppConversation,
    openDirectConversation,
    restoreConversation,
    removeConversation,
    revokeConversationMessage,
    ...groupActions(requireClient, (id) => {
      removeConversation(id)
      navigate("/chat", { replace: true })
    }),
  }
}
