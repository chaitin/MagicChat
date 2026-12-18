import { useMemo } from "react"
import type {
  ClientConversation,
  ContactApp,
  ContactUser,
} from "@/lib/client-data-api"
import type { ClientConversationMessageState } from "@/lib/client-data-context"
import { useGroupDetails } from "@/features/groups/groups"
import { useSdk } from "@/sdk/context"
import { hydrateConversationUsers, hydrateMessageUsers } from "./projections"

export function useChatProfiles(
  conversations: ClientConversation[],
  conversationMessageStates: Record<string, ClientConversationMessageState>,
  routeConversationId: string,
  usersById: Record<string, ContactUser>,
  contactApps: ContactApp[]
) {
  const sdk = useSdk()
  const groupDetail = useGroupDetails(
    sdk?.client,
    conversations.find(
      (c) => c.id === routeConversationId && c.type === "group"
    )?.id ?? ""
  )
  const visibleConversations = useMemo(() => {
    const appsById = Object.fromEntries(contactApps.map((app) => [app.id, app]))
    return conversations.map((conversation) => {
      if (groupDetail?.id === conversation.id) {
        const { members, announcement, visibility, entityRevision } =
          groupDetail
        return hydrateConversationUsers(
          {
            ...conversation,
            members,
            announcement,
            visibility: visibility ?? conversation.visibility,
            entityRevision,
          },
          usersById,
          appsById
        )
      }
      return hydrateConversationUsers(conversation, usersById, appsById)
    })
  }, [contactApps, conversations, usersById, groupDetail])
  const visibleConversationMessageStates = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(conversationMessageStates).map(
          ([conversationId, state]) => [
            conversationId,
            {
              ...state,
              messages: state.messages.map((message) =>
                hydrateMessageUsers(message, usersById)
              ),
            },
          ]
        )
      ),
    [conversationMessageStates, usersById]
  )
  return { visibleConversations, visibleConversationMessageStates }
}
