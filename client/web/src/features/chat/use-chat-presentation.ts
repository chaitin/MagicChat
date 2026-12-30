import * as React from "react"
import { createConversationMentionLabelResolver } from "@/lib/conversation-mention-labels"
import { useClientData } from "@/lib/client-data-context"
import { useAppPresence } from "@/sdk/use-app-presence"
import type {
  ClientMessage,
  ClientConversation,
  ContactUser,
  ContactApp,
} from "@/lib/client-data-api"
import { toConversationPanelMessage } from "@/lib/conversation-message-presenter"
const emptyClientMessages: ClientMessage[] = []
export function useChatPresentation(
  activeConversation: ClientConversation | null,
  activeClientMessages: ClientMessage[] = emptyClientMessages
) {
  const { me, usersById, contactApps } = useClientData()
  const activeConversationReadOnlyReason =
    activeConversation?.canSend === false && !activeConversation.topic?.archived
      ? activeConversation.type === "app" ||
        activeConversation.topic?.parentConversationType === "app"
        ? "你当前无权直接使用此应用"
        : "当前会话不能发送消息"
      : undefined
  const activeClientMessagesById = React.useMemo(
    () => new Map(activeClientMessages.map((message) => [message.id, message])),
    [activeClientMessages]
  )
  const activeClientMessagesByIdRef = React.useRef(activeClientMessagesById)
  React.useEffect(() => {
    activeClientMessagesByIdRef.current = activeClientMessagesById
  }, [activeClientMessagesById])
  const contactsById = React.useMemo(
    () => new Map(Object.entries(usersById)),
    [usersById]
  )
  const contactAppsByLookup = React.useMemo(() => {
    const appsByLookup = new Map<string, ContactApp>()

    for (const app of contactApps) {
      appsByLookup.set(app.id, app)
    }

    return appsByLookup
  }, [contactApps])
  const activeMentionLabelResolver = React.useMemo(
    () =>
      createConversationMentionLabelResolver({
        appsById: contactAppsByLookup,
        contactsById,
        conversationMembers: activeConversation?.members,
        currentUser: {
          id: me.id,
          name: me.name,
          nickname: me.nickname,
        },
      }),
    [
      activeConversation?.members,
      contactAppsByLookup,
      contactsById,
      me.id,
      me.name,
      me.nickname,
    ]
  )
  const activeMentionLabelResolverRef = React.useRef(activeMentionLabelResolver)
  React.useEffect(() => {
    activeMentionLabelResolverRef.current = activeMentionLabelResolver
  }, [activeMentionLabelResolver])
  const activeAppId =
    activeConversation?.type === "app"
      ? activeConversation.members?.find((member) => member.type === "app")?.id
      : undefined
  const appOnline = useAppPresence(
    activeAppId,
    activeAppId ? contactAppsByLookup.get(activeAppId)?.online : undefined
  )
  const activeConversationOnline = activeConversation
    ? getConversationOnlineStatus(
        activeConversation,
        me.id,
        contactsById,
        appOnline
      )
    : undefined
  const activeMessages = React.useMemo(
    () =>
      activeConversation
        ? activeClientMessages.map((message) =>
            toConversationPanelMessage(
              message,
              activeConversation,
              me,
              usersById,
              contactAppsByLookup,
              activeClientMessagesById,
              activeMentionLabelResolver
            )
          )
        : [],
    [
      activeClientMessages,
      activeClientMessagesById,
      activeConversation,
      activeMentionLabelResolver,
      contactAppsByLookup,
      usersById,
      me,
    ]
  )
  return {
    activeConversationReadOnlyReason,
    activeMentionLabelResolver,
    activeMentionLabelResolverRef,
    activeClientMessagesByIdRef,
    activeConversationOnline,
    contactsById,
    contactAppsByLookup,
    activeMessages,
    activeClientMessages,
  }
}
function getConversationOnlineStatus(
  conversation: ClientConversation,
  currentUserId: string,
  contactsById: ReadonlyMap<string, ContactUser>,
  appOnline: boolean | undefined
) {
  if (conversation.type === "direct") {
    const otherMember = conversation.members?.find(
      (member) => member.id !== currentUserId
    )

    return otherMember
      ? (contactsById.get(otherMember.id)?.online ?? false)
      : false
  }

  if (conversation.type === "app") {
    return appOnline
  }

  return undefined
}
