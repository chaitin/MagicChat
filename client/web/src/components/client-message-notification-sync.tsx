import * as React from "react"
import { matchPath, useLocation, useNavigate } from "react-router"
import { toast } from "sonner"

import {
  getBrowserNotificationPermission,
  showBrowserMessageNotification,
} from "@/lib/browser-notifications"
import { createConversationMentionLabelResolver } from "@/lib/conversation-mention-labels"
import {
  type ClientConversation,
  type ClientMessage,
  type ClientMessageSender,
  type ClientUser,
  type ContactApp,
  type ContactUser,
  normalizeMessageCreatedEventPayload,
  normalizeMessageCreatedEventNotificationMuted,
} from "@/lib/client-data-api"
import { getMessageSummary } from "@/lib/client-data-state"
import { getConversationAppDisplayName } from "@/lib/conversation-app-profile"
import { useClientData } from "@/lib/client-data-context"
import { formatMentionTemplateText } from "@/lib/message-mentions"
import {
  playMessageNotificationSound,
  prepareMessageNotificationSound,
} from "@/lib/message-notification-sound"
import { isBrowserMessageNotificationEnabled } from "@/lib/message-notification-preferences"
import { shouldSuppressMessageNotification } from "@/lib/message-notification-policy"
import { useRealtime } from "@/lib/realtime-context"
import { useSdk } from "@/sdk/context"

const enableNotificationToastId = "enable-browser-message-notifications"
const enableNotificationToastText =
  "收到新消息，左上角点击头像，在设置中可以开启桌面通知"

export function ClientMessageNotificationSync() {
  const location = useLocation()
  const navigate = useNavigate()
  const sdk = useSdk()
  const { subscribeRealtimeEvent } = useRealtime()
  const { contactApps, contacts, conversations, foregroundConversationId, me } =
    useClientData()
  const contactAppsById = React.useMemo(
    () => new Map(contactApps.map((app) => [app.id, app])),
    [contactApps]
  )
  const activeConversationId = React.useMemo(
    () =>
      matchPath("/chat/:conversationId", location.pathname)?.params
        .conversationId ?? "",
    [location.pathname]
  )
  const visibleConversationId = foregroundConversationId || activeConversationId
  // 系统通知可能比当前登录会话存活得更久。
  const activeAccount = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    activeAccount.current = me.id
    return () => {
      activeAccount.current = null
    }
  }, [me.id])

  React.useEffect(() => {
    prepareMessageNotificationSound()
  }, [])

  React.useEffect(() => {
    function notify(conversationId: string, tag: string, body: string) {
      playMessageNotificationSound()
      if (
        document.visibilityState === "visible" &&
        (!sdk || document.hasFocus()) &&
        conversationId === visibleConversationId
      )
        return
      if (!isBrowserMessageNotificationEnabled()) return
      if (
        getBrowserNotificationPermission() !== "granted" ||
        !showBrowserMessageNotification({
          body,
          tag,
          title: "收到新消息",
          onClick: () => {
            if (activeAccount.current !== me.id) return
            window.focus()
            navigate(`/chat/${encodeURIComponent(conversationId)}`)
          },
        })
      ) {
        toast.info(enableNotificationToastText, {
          id: enableNotificationToastId,
        })
      }
    }
    if (sdk) {
      return sdk.client.notifications.subscribe((event) => {
        if (event.userId !== sdk.identity.user.id) return
        const summary = event.summary.trim() || "收到一条新消息"
        notify(
          event.conversationId,
          event.messageId,
          event.sender ? event.sender + ": " + summary : summary
        )
      })
    }
    return subscribeRealtimeEvent("message.created", (payload) => {
      try {
        const message = normalizeMessageCreatedEventPayload(payload)
        const conversation = conversations.find(
          (currentConversation) =>
            currentConversation.id === message.conversationId
        )
        if (
          shouldSuppressMessageNotification({
            conversation,
            currentUserId: me.id,
            eventNotificationMuted:
              normalizeMessageCreatedEventNotificationMuted(payload),
            message,
          })
        ) {
          return
        }
        const senderName = getMessageNotificationSenderName({
          appsById: contactAppsById,
          contacts,
          conversation,
          me,
          sender: message.sender,
        })
        const body = `${senderName}: ${getMessageNotificationSummary({
          appsById: contactAppsById,
          contacts,
          conversation,
          me,
          message,
        })}`

        notify(message.conversationId, message.id, body)
      } catch {
        // Ignore malformed realtime events. The websocket remains usable.
      }
    })
  }, [
    contactAppsById,
    contacts,
    conversations,
    me,
    navigate,
    sdk,
    subscribeRealtimeEvent,
    visibleConversationId,
  ])

  return null
}

function getMessageNotificationSenderName({
  contacts,
  conversation,
  appsById,
  me,
  sender,
}: {
  appsById: ReadonlyMap<string, ContactApp>
  contacts: ContactUser[]
  conversation: ClientConversation | undefined
  me: ClientUser
  sender: ClientMessageSender
}) {
  if (sender.type === "system") {
    return "系统"
  }

  if (sender.type === "app") {
    return getConversationAppDisplayName(conversation, sender.id, appsById)
  }

  if (sender.id === me.id) {
    return formatUserName(me)
  }

  const contact = contacts.find(
    (currentContact) => currentContact.id === sender.id
  )
  if (contact) {
    return formatUserName(contact)
  }

  const member = conversation?.members?.find(
    (currentMember) => currentMember.id === sender.id
  )
  if (member) {
    return formatUserName(member)
  }

  if (conversation?.type === "direct") {
    return conversation.name
  }

  return "未知用户"
}

function getMessageNotificationSummary({
  appsById,
  contacts,
  conversation,
  me,
  message,
}: {
  appsById: ReadonlyMap<string, ContactApp>
  contacts: ContactUser[]
  conversation: ClientConversation | undefined
  me: ClientUser
  message: ClientMessage
}) {
  const mentionLabelResolver = createConversationMentionLabelResolver({
    appsById,
    contactsById: new Map(contacts.map((contact) => [contact.id, contact])),
    conversation,
    currentUser: me,
  })
  const summary = formatMentionTemplateText(
    getMessageSummary(message),
    mentionLabelResolver
  )
    .trim()
    .replace(/\s+/g, " ")

  return summary || "收到一条新消息"
}

function formatUserName(user: { name: string; nickname: string }) {
  const name = user.name.trim()
  const nickname = user.nickname.trim()

  return nickname || name
}
