import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { DesktopConversation, DesktopMessage } from "../../../../shared/account-data"
import {
  advanceLocalMessageGap,
  isConfirmedMessage,
  mergeLocalMessageWindows,
  type MessageGap,
} from "../../../../shared/message-window"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { MentionTarget } from "@/lib/message-mentions"
import { shouldReloadConversationListForSelection } from "@/features/chat/conversation-list-order"
import { createCoalescedConversationListLoader } from "@/features/chat/conversation-list-loader"
import { builtinAssistantAppId } from "../conversation-mentions"
import { loadMessageLocationContext } from "../message-location"
import {
  boundMessageWindow,
  hasEarlierMessages,
  mergeRefreshedMessages,
  retainMessageWindow,
  MAX_VISIBLE_MESSAGES,
  visibleMessageGap,
} from "../bounded-message-window"
import {
  captureMessageScroll,
  restoreMessageScroll,
  type MessageScrollSnapshot,
} from "../message-scroll-anchor"

export function useChatData({
  targetId,
  userId,
  userName,
  activeSection,
}: {
  targetId: string
  userId: string
  userName: string
  activeSection: string
}) {
  const { showToast } = useAnimatedToast()
  const [conversations, setConversations] = useState<DesktopConversation[]>([])
  const [messages, setMessages] = useState<DesktopMessage[]>([])
  const [selectedId, setSelectedIdState] = useState<string | null>(null)
  const [transientConversation, setTransientConversation] = useState<DesktopConversation | null>(
    null,
  )
  const [loadingConversations, setLoadingConversations] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [loadingBeforeMessages, setLoadingBeforeMessages] = useState(false)
  const [beforeMessagesError, setBeforeMessagesError] = useState(false)
  const [hasMoreBeforeMessages, setHasMoreBeforeMessages] = useState(false)
  const [hasMoreAfterMessages, setHasMoreAfterMessages] = useState(false)
  const [messageGap, setMessageGap] = useState<MessageGap | null>(null)
  const [loadingGap, setLoadingGap] = useState(false)
  const loadingGapRef = useRef(false)
  const [conversationRevision, setConversationRevision] = useState(0)
  const [messageRevision, setMessageRevision] = useState(0)
  const [contactRevision, setContactRevision] = useState(0)
  const [focusRevision, setFocusRevision] = useState(0)
  const focusRevisionRef = useRef(0)
  const readInFlightRef = useRef(new Set<string>())
  const acknowledgedReadSeqRef = useRef(new Map<string, number>())
  const [openReadIntent, setOpenReadIntent] = useState<{
    targetId: string
    conversationId: string
    messageId?: string
  } | null>(null)
  const [mentionLabels, setMentionLabels] = useState<Map<string, string>>(new Map())
  const [resolvedUserNames, setResolvedUserNames] = useState<{
    targetId: string
    names: Map<string, string>
  } | null>(null)
  const requestedUserNameIds = useRef({ targetId, ids: new Set<string>() })
  if (requestedUserNameIds.current.targetId !== targetId) {
    requestedUserNameIds.current = { targetId, ids: new Set() }
  }
  const [onlineContacts, setOnlineContacts] = useState<{
    targetId: string
    keys: ReadonlySet<string>
  } | null>(null)
  const [pendingReactionKeys, setPendingReactionKeys] = useState<Set<string>>(new Set())
  const [revokingMessageIds, setRevokingMessageIds] = useState<Set<string>>(new Set())
  const [newMessageCount, setNewMessageCount] = useState(0)
  const realtimeRevisionRef = useRef(0)
  const realtimeTargetRef = useRef(targetId)
  if (realtimeTargetRef.current !== targetId) {
    realtimeTargetRef.current = targetId
    realtimeRevisionRef.current = 0
  }
  const conversationListLoaderRef = useRef<ReturnType<
    typeof createCoalescedConversationListLoader
  > | null>(null)
  const loadingBeforeRef = useRef(false)
  const pendingHistoryRefreshRef = useRef(false)
  const loadingAfterRef = useRef(false)
  const messageWindowRevisionRef = useRef(0)
  const locatingWindowRef = useRef<number | null>(null)
  const browsingOlderWindowRef = useRef(false)
  const scrollSnapshotRef = useRef<MessageScrollSnapshot | null>(null)
  const sectionScrollRef = useRef<{
    targetId: string
    conversationId: string
    snapshot: MessageScrollSnapshot
    atBottom: boolean
  } | null>(null)
  const scrollToBottomRef = useRef(true)
  const isAtBottomRef = useRef(true)
  const messagesRef = useRef(messages)
  const selectedIdRef = useRef(selectedId)
  const openingTopicsRef = useRef(new Set<string>())
  const loadedConversationIdRef = useRef<string | null>(null)
  const loadedConversationTargetRef = useRef<string | null>(null)
  const loadedMessageRevisionRef = useRef(-1)
  const historyRef = useRef<HTMLDivElement>(null)
  selectedIdRef.current = selectedId
  messagesRef.current = messages

  const selected = useMemo(
    () =>
      conversations.find((conversation) => conversation.id === selectedId) ??
      (transientConversation?.id === selectedId ? transientConversation : null),
    [conversations, selectedId, transientConversation],
  )

  useEffect(() => {
    const refreshFocus = () => {
      if (document.visibilityState !== "visible") setOpenReadIntent(null)
      focusRevisionRef.current++
      setFocusRevision((revision) => revision + 1)
    }
    document.addEventListener("visibilitychange", refreshFocus)
    window.addEventListener("focus", refreshFocus)
    return () => {
      document.removeEventListener("visibilitychange", refreshFocus)
      window.removeEventListener("focus", refreshFocus)
    }
  }, [])

  useEffect(() => {
    if (!openReadIntent) return
    const frame = window.requestAnimationFrame(() => {
      focusRevisionRef.current++
      setFocusRevision((revision) => revision + 1)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [openReadIntent])

  useEffect(() => {
    const clearOpenRead = () =>
      setOpenReadIntent((current) => (current === openReadIntent ? null : current))
    const matchesOpenReadIntent =
      openReadIntent?.targetId === targetId && openReadIntent.conversationId === selectedId
    const openReadMessageId = matchesOpenReadIntent ? openReadIntent.messageId : undefined
    const explicitlyOpened =
      matchesOpenReadIntent &&
      (!openReadMessageId ||
        messages.some(
          (message) =>
            message.conversationId === selectedId &&
            message.id === openReadMessageId &&
            !message.virtualType &&
            !message.deliveryStatus,
        ))
    if (
      openReadIntent &&
      (!matchesOpenReadIntent || activeSection !== "chat" || document.visibilityState !== "visible")
    )
      clearOpenRead()
    const readKey = `${targetId}:${selectedId}`
    if (
      !window.desktop ||
      !selectedId ||
      !selected ||
      activeSection !== "chat" ||
      loadingMessages ||
      loadedConversationIdRef.current !== selectedId ||
      loadedConversationTargetRef.current !== targetId ||
      document.visibilityState !== "visible" ||
      readInFlightRef.current.has(readKey)
    )
      return
    if (selected.type === "topic" && !selected.topic?.participating) {
      clearOpenRead()
      return
    }
    if (!explicitlyOpened && (!selected.unreadCount || !document.hasFocus())) return
    const upToSeq = Math.max(
      0,
      ...messages
        .filter(
          (message) =>
            message.conversationId === selectedId &&
            !message.virtualType &&
            !message.deliveryStatus,
        )
        .map((message) => message.seq),
    )
    if (
      upToSeq <=
      Math.max(selected.lastReadSeq ?? 0, acknowledgedReadSeqRef.current.get(readKey) ?? 0)
    ) {
      if (explicitlyOpened) clearOpenRead()
      return
    }
    const requestIntent = explicitlyOpened ? openReadIntent : null
    const conversationId = selectedId
    const requestFocusRevision = focusRevisionRef.current
    readInFlightRef.current.add(readKey)
    const finishRead = (retryAfterFocus: boolean) => {
      readInFlightRef.current.delete(readKey)
      // Replay a focus/visibility check skipped while IPC was in flight, without polling.
      if (retryAfterFocus && focusRevisionRef.current !== requestFocusRevision) {
        setFocusRevision((revision) => revision + 1)
      }
    }
    void window.desktop.accountData
      .markConversationRead({ targetId, conversationId, upToSeq })
      .then((result) => {
        finishRead(!result.ok)
        if (result.ok) {
          acknowledgedReadSeqRef.current.set(
            readKey,
            Math.max(acknowledgedReadSeqRef.current.get(readKey) ?? 0, upToSeq),
          )
          // 列表快照可晚于IPC确认到达，不能据旧未读数重复提交同一序号。
          if (requestIntent)
            setOpenReadIntent((current) => (current === requestIntent ? null : current))
          setFocusRevision((revision) => revision + 1)
        }
      })
      .catch(() => finishRead(true))
  }, [
    activeSection,
    focusRevision,
    openReadIntent,
    loadingMessages,
    messages,
    selected?.lastReadSeq,
    selected?.topic?.participating,
    selected?.type,
    selected?.unreadCount,
    selectedId,
    targetId,
  ])

  const setSelectedId = useCallback(
    (conversationId: string | null, options?: { readMessageId: string }) => {
      if (
        shouldReloadConversationListForSelection(
          conversations,
          selectedIdRef.current,
          conversationId,
          Date.now(),
        )
      ) {
        setConversationRevision((revision) => revision + 1)
      }
      if (conversationId !== selectedIdRef.current) {
        loadedConversationIdRef.current = null
        loadedConversationTargetRef.current = null
      }
      setOpenReadIntent(
        conversationId && document.visibilityState === "visible"
          ? { targetId, conversationId, messageId: options?.readMessageId }
          : null,
      )
      setTransientConversation(null)
      setSelectedIdState(conversationId)
    },
    [conversations, targetId],
  )

  const openTopicConversation = useCallback(
    async (conversationId: string) => {
      if (conversations.some((conversation) => conversation.id === conversationId)) {
        setSelectedId(conversationId)
        return
      }
      if (!window.desktop || openingTopicsRef.current.has(conversationId)) return
      openingTopicsRef.current.add(conversationId)
      const previousId = selectedIdRef.current
      try {
        const result = await window.desktop.accountData.openTopicConversation({
          targetId,
          conversationId,
        })
        if (!result.ok) {
          showToast({ status: "error", title: "无法加入话题", description: result.error.message })
          return
        }
        if (selectedIdRef.current !== previousId) return
        setSelectedId(conversationId)
        setTransientConversation(result.data)
        setConversationRevision((revision) => revision + 1)
      } catch {
        showToast({ status: "error", title: "无法加入话题，请稍后重试" })
      } finally {
        openingTopicsRef.current.delete(conversationId)
      }
    },
    [conversations, setSelectedId, showToast, targetId],
  )

  useEffect(() => {
    if (!window.desktop) return
    return window.desktop.accountData.onChanged((event) => {
      if (
        event.targetId !== targetId ||
        event.targetId !== realtimeTargetRef.current ||
        event.revision <= realtimeRevisionRef.current
      )
        return
      realtimeRevisionRef.current = event.revision
      if (event.messageSendFailure) {
        showToast({
          status: "error",
          title: "发送消息失败",
          description: event.messageSendFailure.message,
        })
      }
      if (event.domains.includes("conversations")) {
        setConversationRevision((revision) => revision + 1)
      }
      if (event.domains.includes("contacts")) {
        setContactRevision((revision) => revision + 1)
      }
      if (
        event.domains.includes("messages") &&
        selectedId &&
        (event.conversationIds.length === 0 || event.conversationIds.includes(selectedId))
      ) {
        setMessageRevision((revision) => revision + 1)
      }
    })
  }, [selectedId, showToast, targetId])

  useEffect(() => {
    if (!window.desktop || !targetId) return
    const loader = createCoalescedConversationListLoader(
      () =>
        window.desktop!.accountData.listConversations({
          targetId,
          selectedConversationId: selectedIdRef.current,
        }),
      (result) => {
        if (result.ok) setConversations(result.data)
        else
          showToast({ status: "error", title: "无法读取对话", description: result.error.message })
        setLoadingConversations(false)
      },
      () => {
        showToast({ status: "error", title: "无法读取对话" })
        setLoadingConversations(false)
      },
    )
    conversationListLoaderRef.current = loader
    loader.request()
    return () => {
      loader.dispose()
      if (conversationListLoaderRef.current === loader) conversationListLoaderRef.current = null
    }
  }, [showToast, targetId])

  useEffect(() => {
    if (conversationRevision > 0) conversationListLoaderRef.current?.request()
  }, [conversationRevision])

  useEffect(() => {
    if (!window.desktop || !targetId) return
    let cancelled = false
    void window.desktop.accountData.getContacts(targetId).then((result) => {
      if (cancelled || !result.ok) return
      const labels = new Map<string, string>([[`user:${userId.toLowerCase()}`, userName]])
      for (const user of result.data.users) {
        labels.set(`user:${user.id.toLowerCase()}`, user.nickname || user.name)
      }
      for (const app of result.data.apps) {
        labels.set(`app:${app.id.toLowerCase()}`, app.name)
      }
      const keys = new Set<string>()
      for (const user of result.data.users) {
        if (user.online) keys.add(`user:${user.id.toLowerCase()}`)
      }
      for (const app of result.data.apps) {
        if (app.online) keys.add(`app:${app.id.toLowerCase()}`)
      }
      setMentionLabels(labels)
      setOnlineContacts({ targetId, keys })
    })
    return () => {
      cancelled = true
    }
  }, [contactRevision, targetId, userId, userName])

  useEffect(() => {
    if (!window.desktop) return
    const ids = new Set<string>()
    for (const message of messages) {
      if (message.replyTo?.senderType === "user" && message.replyTo.senderId) {
        const id = message.replyTo.senderId.toLowerCase()
        if (!requestedUserNameIds.current.ids.has(id)) ids.add(id)
      }
      for (const reaction of message.reactions) {
        for (const user of reaction.users) {
          if (
            user.type !== "app" &&
            user.id &&
            !requestedUserNameIds.current.ids.has(user.id.toLowerCase())
          ) {
            ids.add(user.id.toLowerCase())
          }
        }
      }
    }
    // 会话列表要用最新一条消息的发送者名字，同样按通讯录现查。
    for (const conversation of conversations) {
      const sender = conversation.lastMessageSender
      if (
        sender?.type === "user" &&
        sender.id &&
        !requestedUserNameIds.current.ids.has(sender.id.toLowerCase())
      ) {
        ids.add(sender.id.toLowerCase())
      }
    }
    const parent = conversations.find((item) => item.id === selected?.topic?.parentConversationId)
    if (
      selected?.type === "group" ||
      (selected?.type === "topic" &&
        (selected.topic?.parentConversationType === "group" || parent?.type === "group"))
    ) {
      const members = selected.members?.length ? selected.members : (parent?.members ?? [])
      for (const member of members) {
        const id = member.id.toLowerCase()
        if (
          member.type === "user" &&
          !member.nickname.trim() &&
          !member.name.trim() &&
          !mentionLabels.has(`user:${id}`) &&
          !requestedUserNameIds.current.ids.has(id)
        )
          ids.add(id)
      }
    }
    const pending = [...ids]
    for (let index = 0; index < pending.length; index += 100) {
      const batch = pending.slice(index, index + 100)
      batch.forEach((id) => requestedUserNameIds.current.ids.add(id))
      void window.desktop.accountData
        .resolveUserNames({ targetId, userIds: batch })
        .then((result) => {
          if (requestedUserNameIds.current.targetId !== targetId) return
          if (!result.ok) throw new Error(result.error.message)
          setResolvedUserNames((current) => {
            const names = new Map(current?.targetId === targetId ? current.names : [])
            for (const user of result.data) {
              if (user.name) names.set(user.id.toLowerCase(), user.name)
            }
            return { targetId, names }
          })
        })
        .catch(() => {
          if (requestedUserNameIds.current.targetId === targetId) {
            batch.forEach((id) => requestedUserNameIds.current.ids.delete(id))
          }
        })
    }
  }, [conversations, mentionLabels, messages, selected, targetId])

  const resolveMentionLabel = useCallback(
    (target: MentionTarget) => {
      if (target.type === "all") return undefined
      const members = selected?.members?.length
        ? selected.members
        : conversations.find((item) => item.id === selected?.topic?.parentConversationId)?.members
      const member = members?.find(
        (item) => item.type === target.type && item.id.toLowerCase() === target.id.toLowerCase(),
      )
      const memberName =
        member && (member.type === "app" ? member.name : member.nickname.trim() || member.name)
      if (memberName) return memberName
      const contactName = mentionLabels.get(`${target.type}:${target.id.toLowerCase()}`)
      if (contactName) return contactName
      if (target.type === "user" && resolvedUserNames?.targetId === targetId) {
        return resolvedUserNames.names.get(target.id.toLowerCase())
      }
      return undefined
    },
    [conversations, mentionLabels, resolvedUserNames, selected, targetId],
  )

  const setMessageReaction = useCallback(
    async (message: DesktopMessage, text: string, reacted: boolean) => {
      const key = `${message.id}\0${text}`
      if (pendingReactionKeys.has(key) || !window.desktop) return
      setPendingReactionKeys((current) => new Set(current).add(key))
      try {
        const result = await window.desktop.accountData.setMessageReaction({
          targetId,
          conversationId: message.conversationId,
          messageId: message.id,
          text,
          reacted,
        })
        if (!result.ok) {
          showToast({
            status: "error",
            title: "更新表情失败",
            description: result.error.message,
          })
          return
        }
        setMessages((current) => retainMessageWindow(result.data, current))
      } catch {
        showToast({ status: "error", title: "更新表情失败" })
      } finally {
        setPendingReactionKeys((current) => {
          const next = new Set(current)
          next.delete(key)
          return next
        })
      }
    },
    [pendingReactionKeys, showToast, targetId],
  )

  const setConversationPinned = useCallback(
    async (conversationId: string, pinned: boolean) => {
      if (!window.desktop) throw new Error("桌面服务暂不可用")
      const result = await window.desktop.accountData.setConversationPinned({
        targetId,
        conversationId,
        pinned,
      })
      if (!result.ok) throw new Error(result.error.message)
      setConversationRevision((revision) => revision + 1)
    },
    [targetId],
  )

  const setConversationMuted = useCallback(
    async (conversationId: string, muted: boolean) => {
      if (!window.desktop) throw new Error("桌面服务暂不可用")
      const result = await window.desktop.accountData.setConversationMuted({
        targetId,
        conversationId,
        muted,
      })
      if (!result.ok) throw new Error(result.error.message)
      setConversationRevision((revision) => revision + 1)
    },
    [targetId],
  )

  const dismissConversation = useCallback(
    async (conversationId: string) => {
      if (!window.desktop) throw new Error("桌面服务暂不可用")
      const result = await window.desktop.accountData.dismissConversation({
        targetId,
        conversationId,
      })
      if (!result.ok) throw new Error(result.error.message)
      if (selectedIdRef.current === conversationId) {
        setSelectedIdState(null)
        setTransientConversation(null)
        setMessages([])
      }
      setConversationRevision((revision) => revision + 1)
    },
    [targetId],
  )

  const submitChoiceResponse = useCallback(
    async (message: DesktopMessage, optionIds: string[]) => {
      if (!window.desktop) throw new Error("桌面服务暂不可用")
      const result = await window.desktop.accountData.submitChoiceResponse({
        targetId,
        conversationId: message.conversationId,
        messageId: message.id,
        optionIds,
      })
      if (!result.ok) throw new Error(result.error.message)
      if (selectedIdRef.current === message.conversationId) {
        setMessages((current) => retainMessageWindow(result.data, current))
      }
    },
    [targetId],
  )

  const applySentMessages = useCallback(
    (conversationId: string, nextMessages: DesktopMessage[]) => {
      if (selectedIdRef.current !== conversationId) return
      scrollToBottomRef.current = true
      setMessages((current) => retainMessageWindow(nextMessages, current))
    },
    [],
  )

  const sendTextMessage = useCallback(
    (content: string, bodyType: "text" | "markdown" | "link", replyToMessageId?: string) => {
      const conversationId = selectedIdRef.current
      if (!conversationId || !window.desktop) return
      scrollToBottomRef.current = true
      void window.desktop.accountData
        .sendTextMessage({ targetId, conversationId, content, bodyType, replyToMessageId })
        .then((result) => {
          if (selectedIdRef.current !== conversationId) return
          if (result.ok) {
            setMessages((current) => retainMessageWindow(result.data, current))
            return
          }
          showToast({
            status: "error",
            title: "发送消息失败",
            description: result.error.message,
          })
        })
        .catch(() => {
          if (selectedIdRef.current === conversationId) {
            showToast({ status: "error", title: "发送消息失败" })
          }
        })
    },
    [showToast, targetId],
  )

  const createMessageTopic = useCallback(
    async (message: DesktopMessage) => {
      if (!window.desktop) throw new Error("桌面服务暂不可用")
      const result = await window.desktop.accountData.createMessageTopic({
        targetId,
        conversationId: message.conversationId,
        messageId: message.id,
      })
      if (!result.ok) throw new Error(result.error.message)
      setConversations(result.data.conversations)
      if (selectedIdRef.current === message.conversationId) {
        setMessages((current) => retainMessageWindow(result.data.messages, current))
      }
      return result.data
    },
    [targetId],
  )

  const revokeMessage = useCallback(
    async (message: DesktopMessage) => {
      if (!window.desktop || revokingMessageIds.has(message.id)) return
      setRevokingMessageIds((current) => new Set(current).add(message.id))
      try {
        const result = await window.desktop.accountData.revokeMessage({
          targetId,
          conversationId: message.conversationId,
          messageId: message.id,
        })
        if (!result.ok) throw new Error(result.error.message)
        if (selectedIdRef.current === message.conversationId) {
          setMessages((current) => retainMessageWindow(result.data, current))
        }
      } catch (error) {
        showToast({
          status: "error",
          title: "撤回消息失败",
          description: error instanceof Error ? error.message : undefined,
        })
      } finally {
        setRevokingMessageIds((current) => {
          const next = new Set(current)
          next.delete(message.id)
          return next
        })
      }
    },
    [revokingMessageIds, showToast, targetId],
  )

  const retryMessage = useCallback(
    (message: DesktopMessage) => {
      if (!window.desktop || !message.clientMessageId) return
      const conversationId = message.conversationId
      void window.desktop.accountData
        .retryMessage({
          targetId,
          conversationId,
          clientMessageId: message.clientMessageId,
        })
        .then((result) => {
          if (selectedIdRef.current !== conversationId) return
          if (result.ok) {
            setMessages((current) => retainMessageWindow(result.data, current))
            return
          }
          showToast({
            status: "error",
            title: "重试发送失败",
            description: result.error.message,
          })
        })
        .catch(() => {
          if (selectedIdRef.current === conversationId) {
            showToast({ status: "error", title: "重试发送失败" })
          }
        })
    },
    [showToast, targetId],
  )

  useEffect(() => {
    if (!selectedId || !window.desktop) {
      loadedConversationIdRef.current = null
      loadedConversationTargetRef.current = null
      setMessages([])
      return
    }
    let cancelled = false
    const switchingConversation =
      loadedConversationIdRef.current !== selectedId ||
      loadedConversationTargetRef.current !== targetId
    const latestConfirmedSeq =
      messagesRef.current
        .filter(
          (message) =>
            message.conversationId === selectedId &&
            !message.virtualType &&
            !message.deliveryStatus,
        )
        .at(-1)?.seq ?? 0
    // 摘要快照也能带来新消息序号；已覆盖的快照不重复读取，但消息编辑通知仍须刷新。
    if (
      !switchingConversation &&
      loadedMessageRevisionRef.current === messageRevision &&
      latestConfirmedSeq >= (selected?.lastMessageSeq ?? 0)
    )
      return
    if (switchingConversation) {
      browsingOlderWindowRef.current = false
      pendingHistoryRefreshRef.current = false
      messageWindowRevisionRef.current++
      locatingWindowRef.current = null
      scrollToBottomRef.current = true
      isAtBottomRef.current = true
      setNewMessageCount(0)
      scrollSnapshotRef.current = null
      setHasMoreBeforeMessages(false)
      setBeforeMessagesError(false)
      setHasMoreAfterMessages(false)
      setMessageGap(null)
      setLoadingMessages(true)
    } else if (browsingOlderWindowRef.current) {
      return
    } else if (loadingBeforeRef.current) {
      pendingHistoryRefreshRef.current = true
      return
    }
    const revision = messageWindowRevisionRef.current
    void window.desktop.accountData
      .listMessages({
        targetId,
        conversationId: selectedId,
        latestLimit: switchingConversation
          ? 50
          : Math.min(
              MAX_VISIBLE_MESSAGES,
              Math.max(50, messagesRef.current.filter((message) => !message.virtualType).length),
            ),
      })
      .then((result) => {
        if (
          cancelled ||
          selectedIdRef.current !== selectedId ||
          messageWindowRevisionRef.current !== revision
        )
          return
        if (result.ok) {
          if (!switchingConversation) {
            const previous = messagesRef.current
            const latestSeq = previous.at(-1)?.seq ?? 0
            const receivedCount = result.data.filter(
              (message) => message.seq > latestSeq && !message.isMine,
            ).length
            if (receivedCount > 0) {
              if (isAtBottomRef.current) scrollToBottomRef.current = true
              else setNewMessageCount((count) => count + receivedCount)
            }
          }
          const bounded = switchingConversation
            ? boundMessageWindow(result.data, "newer")
            : mergeRefreshedMessages(messagesRef.current, result.data, isAtBottomRef.current)
          if (bounded.removedAfter) browsingOlderWindowRef.current = true
          // 只有有效响应写入窗口后才完成切换；途中被实时事件取消仍是首次加载。
          loadedConversationIdRef.current = selectedId
          loadedConversationTargetRef.current = targetId
          loadedMessageRevisionRef.current = messageRevision
          setMessages(bounded.messages)
          const oldestMessage = bounded.messages.find(isConfirmedMessage)
          setHasMoreBeforeMessages(Boolean(oldestMessage && oldestMessage.seq > 1))
          setHasMoreAfterMessages(bounded.removedAfter)
          setMessageGap(null)
        } else {
          setMessages([])
          showToast({
            status: "error",
            title: "无法读取聊天记录",
            description: result.error.message,
          })
        }
      })
      .catch(() => {
        if (
          !cancelled &&
          selectedIdRef.current === selectedId &&
          messageWindowRevisionRef.current === revision
        ) {
          setMessages([])
          showToast({ status: "error", title: "无法读取聊天记录" })
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false)
      })
    return () => {
      cancelled = true
    }
  }, [messageRevision, selectedId, selected?.lastMessageSeq, showToast, targetId])

  const updateHistoryScrollPosition = useCallback(
    (viewport: HTMLDivElement) => {
      if (viewport.clientHeight === 0) return
      const atBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 48
      isAtBottomRef.current = !browsingOlderWindowRef.current && atBottom
      if (selectedIdRef.current) {
        sectionScrollRef.current = {
          targetId,
          conversationId: selectedIdRef.current,
          snapshot: captureMessageScroll(viewport),
          atBottom: isAtBottomRef.current,
        }
      }
      if (atBottom && !browsingOlderWindowRef.current) setNewMessageCount(0)
    },
    [targetId],
  )

  const jumpToLocalMessage = useCallback(
    async (messageId: string, beforeSeq?: number, isCurrent?: () => boolean) => {
      const conversationId = selectedIdRef.current
      if (!window.desktop || !conversationId) throw new Error("会话不可用")
      const revision = ++messageWindowRevisionRef.current
      locatingWindowRef.current = revision
      const isActive = () =>
        realtimeTargetRef.current === targetId &&
        selectedIdRef.current === conversationId &&
        messageWindowRevisionRef.current === revision &&
        (isCurrent?.() ?? true)
      try {
        const [context, latest] = await Promise.all([
          loadMessageLocationContext({
            accountData: window.desktop.accountData,
            targetId,
            conversationId,
            messageId,
            beforeSeq,
            isCurrent: isActive,
          }),
          window.desktop.accountData.listMessages({ targetId, conversationId, latestLimit: 50 }),
        ])
        if (!isActive() || !context) return false
        if (!latest.ok) throw new Error(latest.error.message)
        const visible = messagesRef.current.filter(
          (message) => message.conversationId === conversationId,
        )
        const currentAndLatest = mergeLocalMessageWindows(visible, latest.data)
        const recent =
          visible.length && !browsingOlderWindowRef.current && !currentAndLatest.gap
            ? currentAndLatest.messages
            : latest.data
        const { messages: merged, gap } = mergeLocalMessageWindows(context.messages, recent)
        const bounded = boundMessageWindow(merged, "older")
        browsingOlderWindowRef.current = context.hasMoreAfter || bounded.removedAfter
        scrollToBottomRef.current = false
        isAtBottomRef.current = false
        scrollSnapshotRef.current = null
        setNewMessageCount(0)
        // 定位已接管窗口，不能再等已失效的首次读取提交就绪状态。
        loadedConversationIdRef.current = conversationId
        loadedConversationTargetRef.current = targetId
        setMessages(bounded.messages)
        setMessageGap(visibleMessageGap(gap, bounded.messages))
        setHasMoreBeforeMessages(context.hasMoreBefore)
        setHasMoreAfterMessages(context.hasMoreAfter || bounded.removedAfter)
        setLoadingMessages(false)
        return true
      } finally {
        if (locatingWindowRef.current === revision) locatingWindowRef.current = null
      }
    },
    [targetId],
  )

  const loadAfterMessages = useCallback(async () => {
    const conversationId = selectedIdRef.current
    const last = messagesRef.current.filter((message) => message.seq > 0).at(-1)
    if (
      !window.desktop ||
      !conversationId ||
      !last ||
      !hasMoreAfterMessages ||
      locatingWindowRef.current !== null ||
      loadingAfterRef.current
    )
      return
    loadingAfterRef.current = true
    const revision = messageWindowRevisionRef.current
    try {
      const result = await window.desktop.accountData.listLocalMessagesAfter({
        targetId,
        conversationId,
        afterSeq: last.seq,
      })
      if (selectedIdRef.current !== conversationId || messageWindowRevisionRef.current !== revision)
        return
      if (!result.ok) throw new Error(result.error.message)
      const viewport = historyRef.current
      if (viewport) scrollSnapshotRef.current = captureMessageScroll(viewport)
      const ids = new Set(messagesRef.current.map((message) => message.id))
      const merged = [
        ...messagesRef.current,
        ...result.data.messages.filter((message) => !ids.has(message.id)),
      ]
      const bounded = boundMessageWindow(merged, "newer")
      isAtBottomRef.current = false
      setMessages(bounded.messages)
      setHasMoreBeforeMessages(
        Boolean(
          result.data.hasMoreBefore ||
          bounded.removedBefore ||
          bounded.messages.some((message) => message.seq > 1),
        ),
      )
      setMessageGap((gap) => visibleMessageGap(gap, bounded.messages))
      browsingOlderWindowRef.current = result.data.hasMoreAfter
      setHasMoreAfterMessages(result.data.hasMoreAfter)
    } catch (error) {
      if (selectedIdRef.current === conversationId) {
        showToast({
          status: "error",
          title: error instanceof Error ? error.message : "无法加载后续消息",
        })
      }
    } finally {
      loadingAfterRef.current = false
    }
  }, [hasMoreAfterMessages, showToast, targetId])

  const loadMessageGap = useCallback(async () => {
    const conversationId = selectedIdRef.current
    const gap = messageGap
    if (
      !window.desktop ||
      !conversationId ||
      !gap ||
      gap.unavailable ||
      locatingWindowRef.current !== null ||
      loadingGapRef.current
    )
      return
    loadingGapRef.current = true
    setLoadingGap(true)
    const revision = messageWindowRevisionRef.current
    try {
      const result = await window.desktop.accountData.listLocalMessagesAfter({
        targetId,
        conversationId,
        afterSeq: gap.afterSeq,
      })
      if (selectedIdRef.current !== conversationId || messageWindowRevisionRef.current !== revision)
        return
      if (!result.ok) throw new Error(result.error.message)
      const viewport = historyRef.current
      if (viewport) scrollSnapshotRef.current = captureMessageScroll(viewport)
      const merged = mergeLocalMessageWindows(messagesRef.current, result.data.messages).messages
      const bounded = boundMessageWindow(merged, "older")
      setMessages(bounded.messages)
      setMessageGap(
        visibleMessageGap(advanceLocalMessageGap(gap, result.data.messages), bounded.messages),
      )
      if (bounded.removedAfter) {
        browsingOlderWindowRef.current = true
        setHasMoreAfterMessages(true)
      }
    } catch (error) {
      if (
        selectedIdRef.current === conversationId &&
        messageWindowRevisionRef.current === revision
      ) {
        showToast({
          status: "error",
          title: error instanceof Error ? error.message : "无法读取本地消息",
        })
      }
    } finally {
      loadingGapRef.current = false
      setLoadingGap(false)
    }
  }, [messageGap, showToast, targetId])

  const scrollToLatestMessage = useCallback(() => {
    const viewport = historyRef.current
    if (!viewport) return
    if (hasMoreAfterMessages && selectedId && window.desktop) {
      const conversationId = selectedId
      const revision = ++messageWindowRevisionRef.current
      void window.desktop.accountData
        .listMessages({ targetId, conversationId, latestLimit: 50 })
        .then((result) => {
          if (
            selectedIdRef.current !== conversationId ||
            messageWindowRevisionRef.current !== revision
          )
            return
          if (!result.ok) throw new Error(result.error.message)
          browsingOlderWindowRef.current = false
          scrollToBottomRef.current = true
          setMessages(result.data)
          setHasMoreBeforeMessages((result.data.find((message) => message.seq > 0)?.seq ?? 0) > 1)
          setHasMoreAfterMessages(false)
          setMessageGap(null)
          setNewMessageCount(0)
        })
        .catch((error: unknown) =>
          showToast({
            status: "error",
            title: error instanceof Error ? error.message : "无法读取聊天记录",
          }),
        )
      return
    }
    viewport.scrollTop = viewport.scrollHeight
    isAtBottomRef.current = true
    scrollToBottomRef.current = false
    setNewMessageCount(0)
  }, [hasMoreAfterMessages, selectedId, showToast, targetId])

  useEffect(() => {
    if (activeSection !== "chat" || loadingMessages) return
    const viewport = historyRef.current
    const content = viewport?.firstElementChild
    if (!viewport || !content || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      if (!browsingOlderWindowRef.current && (isAtBottomRef.current || scrollToBottomRef.current)) {
        viewport.scrollTop = viewport.scrollHeight
      }
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [selectedId, activeSection, loadingMessages])

  useLayoutEffect(() => {
    if (activeSection !== "chat" || !selected || loadingMessages) return
    const viewport = historyRef.current
    if (!viewport) return
    const snapshot = scrollSnapshotRef.current
    if (snapshot) {
      restoreMessageScroll(viewport, snapshot)
      scrollSnapshotRef.current = null
      return
    }
    if (!scrollToBottomRef.current) return
    viewport.scrollTop = viewport.scrollHeight
    const frame = window.requestAnimationFrame(() => {
      viewport.scrollTop = viewport.scrollHeight
      isAtBottomRef.current = true
      scrollToBottomRef.current = false
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeSection, loadingMessages, messages, selected])

  useLayoutEffect(() => {
    if (activeSection !== "chat" || loadingMessages) return
    const viewport = historyRef.current
    const saved = sectionScrollRef.current
    if (!viewport || !saved || saved.targetId !== targetId || saved.conversationId !== selectedId)
      return
    if (saved.atBottom) viewport.scrollTop = viewport.scrollHeight
    else restoreMessageScroll(viewport, saved.snapshot)
  }, [activeSection, loadingMessages, selectedId, targetId])

  const loadBeforeMessages = useCallback(async () => {
    const currentMessages = messagesRef.current
    const oldestMessage = currentMessages.find(isConfirmedMessage)
    if (
      !window.desktop ||
      !selectedId ||
      loadingMessages ||
      !oldestMessage ||
      oldestMessage.conversationId !== selectedId ||
      !hasMoreBeforeMessages ||
      locatingWindowRef.current !== null ||
      loadingBeforeRef.current
    ) {
      return
    }
    const viewport = historyRef.current
    if (!viewport) return
    const conversationId = selectedId
    // Invalidate refreshes that started before this history request.
    const revision = ++messageWindowRevisionRef.current
    loadingBeforeRef.current = true
    setLoadingBeforeMessages(true)
    setBeforeMessagesError(false)
    try {
      const result = await window.desktop.accountData.loadBeforeMessages({
        targetId,
        conversationId,
        beforeSeq: oldestMessage.seq,
        loadedCount: currentMessages.filter(isConfirmedMessage).length,
      })
      if (selectedIdRef.current !== conversationId || messageWindowRevisionRef.current !== revision)
        return
      if (!result.ok) {
        setBeforeMessagesError(true)
        scrollSnapshotRef.current = null
        showToast({
          status: "error",
          title: "无法加载更早消息",
          description: result.error.message,
        })
        return
      }
      const merged = mergeLocalMessageWindows(result.data.messages, messagesRef.current).messages
      const bounded = boundMessageWindow(merged, "older")
      if (!hasEarlierMessages(messagesRef.current, bounded.messages)) {
        scrollSnapshotRef.current = null
        setHasMoreBeforeMessages(result.data.hasMoreBefore)
        setBeforeMessagesError(result.data.hasMoreBefore)
        return
      }
      scrollSnapshotRef.current = captureMessageScroll(viewport)
      setMessages(bounded.messages)
      setMessageGap((gap) => visibleMessageGap(gap, bounded.messages))
      setHasMoreBeforeMessages(result.data.hasMoreBefore || bounded.removedBefore)
      if (bounded.removedAfter) {
        browsingOlderWindowRef.current = true
        setHasMoreAfterMessages(true)
      }
    } catch {
      if (
        selectedIdRef.current === conversationId &&
        messageWindowRevisionRef.current === revision
      ) {
        scrollSnapshotRef.current = null
        setBeforeMessagesError(true)
        showToast({ status: "error", title: "无法加载更早消息" })
      }
    } finally {
      loadingBeforeRef.current = false
      if (selectedIdRef.current === conversationId) {
        setLoadingBeforeMessages(false)
        if (pendingHistoryRefreshRef.current) {
          pendingHistoryRefreshRef.current = false
          setMessageRevision((value) => value + 1)
        }
      }
    }
  }, [hasMoreBeforeMessages, loadingMessages, messages, selectedId, showToast, targetId])

  return {
    conversations,
    messages,
    selected,
    selectedId,
    loadingConversations,
    loadingMessages,
    loadingBeforeMessages,
    beforeMessagesError,
    pendingReactionKeys,
    revokingMessageIds,
    newMessageCount,
    hasMoreAfterMessages,
    messageGap,
    loadingGap,
    historyRef,
    setSelectedId,
    openTopicConversation,
    updateHistoryScrollPosition,
    scrollToLatestMessage,
    jumpToLocalMessage,
    loadAfterMessages,
    loadMessageGap,
    resolveMentionLabel,
    builtinAssistantName: mentionLabels.get(`app:${builtinAssistantAppId}`)?.trim(),
    onlineContactKeys: onlineContacts?.targetId === targetId ? onlineContacts.keys : null,
    setMessageReaction,
    setConversationPinned,
    setConversationMuted,
    dismissConversation,
    submitChoiceResponse,
    applySentMessages,
    sendTextMessage,
    createMessageTopic,
    revokeMessage,
    retryMessage,
    loadBeforeMessages,
  }
}
