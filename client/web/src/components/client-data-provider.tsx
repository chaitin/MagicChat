import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { matchPath, useLocation, useNavigate } from "react-router"

import {
  ClientDataRequestError,
  getCurrentClientUser,
  listClientConversations,
  type ClientConversation,
  type ClientMessage,
  type ClientMessageTopic,
  type ClientUser,
  type MarkConversationReadOptions,
} from "@/lib/client-data-api"
import {
  ClientDataContext,
  type ClientConversationMessageState,
  type ClientDataContextValue,
} from "@/lib/client-data-context"
import { ClientProfileProvider } from "@/components/client-profile-provider"
import {
  clearConversationRemovalState,
  compactConversationMessageState,
  createConversationMessageState,
  emptyConversationMessageState,
  getMessageSummary,
  mergeBootstrapConversationMessageStates,
  mergeConversationMessages,
  mergeConversationSnapshot,
  isLatestConversationSnapshot,
  orderConversations,
  shouldReplaceConversationSnapshot,
  updatePageWithMessage,
} from "@/lib/client-data-state"
import { ProjectProvider } from "@/features/projects/project-provider"
import { CurrentUserContext } from "@/features/profile/current-user"
import { UserLookupContext } from "@/features/profile/user-lookup"
import {
  hydrateConversationUsers,
  hydrateMessageUsers,
  conversationUserIDs,
  messageUserIDs,
} from "@/features/profile/projections"
import { Button } from "@/components/ui/button"
import { ClientLoadingPage } from "@/components/client-loading-page"
import {
  entityKey,
  preserveEntityMetadata,
  type EntityReference,
} from "../../../shared/entity-sync"
import { useDirectory } from "@/features/contacts/use-directory"
import { useUserProfiles } from "@/features/profile/use-user-profiles"
import type { resolveClientEntities } from "@/lib/client-api/entity-sync"
import { useConversationActions } from "@/hooks/use-conversation-actions"
import { useConversationMessageRetention } from "@/hooks/use-conversation-message-retention"
import { useSdk } from "@/sdk/context"
import { webAuth } from "@/sdk/runtime"
import { useGroupDetails } from "@/features/groups/groups"
import {
  normalizeChoiceResponse,
  normalizeReactionResponse,
} from "@/lib/client-api/messages"
import { cards } from "@/sdk/conversations"
import { useSdkChat, workspaceMessageActions } from "@/features/chat/use-chat"
import { toast } from "sonner"
import { useAppInfo } from "@/lib/app-info-context"

type BootstrapState = "loading" | "ready" | "error"

async function restoreWorkspaceUser(): Promise<ClientUser> {
  try {
    const identity = await (await webAuth()).workspaceIdentity()
    return {
      ...identity.user,
      createdAt: "",
      lastOnlineAt: null,
      status: "active",
    }
  } catch (error) {
    if (error instanceof Error && error.message === "unauthorized") {
      throw new ClientDataRequestError("请重新登录", { status: 401 })
    }
    throw error
  }
}

type ProviderProps = { children: ReactNode; workspace?: boolean }
export function ClientDataProvider(props: ProviderProps) {
  const sdk = useSdk()
  return <AccountData key={sdk?.identity.user.id} {...props} />
}

function AccountData({ children, workspace = false }: ProviderProps) {
  const sdk = useSdk()
  const location = useLocation()
  const navigate = useNavigate()
  const { setAuthenticated } = useAppInfo()
  const [bootstrapError, setBootstrapError] =
    useState<ClientDataRequestError | null>(null)
  const [bootstrapState, setBootstrapState] =
    useState<BootstrapState>("loading")
  const [conversations, setConversations] = useState<ClientConversation[]>([])
  const [conversationMessageStates, setConversationMessageStates] = useState<
    Record<string, ClientConversationMessageState>
  >({})
  const [latestCachedMessages, setLatestCachedMessages] = useState<
    Record<string, ClientMessage>
  >({})
  const [foregroundConversationId, setForegroundConversationId] = useState("")
  const shouldLoadConversations =
    !location.pathname.startsWith("/tasks") &&
    !location.pathname.startsWith("/documents/")
  const routeConversationId =
    matchPath("/chat/:conversationId", location.pathname)?.params
      .conversationId ?? ""
  const includedConversationId = foregroundConversationId || routeConversationId
  const includedConversationIdRef = useRef(includedConversationId)
  useEffect(() => {
    includedConversationIdRef.current = includedConversationId
  }, [includedConversationId])
  const [me, setMe] = useState<ClientUser | null>(null)
  const [meError, setMeError] = useState<ClientDataRequestError | null>(null)
  const [meLoading, setMeLoading] = useState(true)
  const [meRefreshing, setMeRefreshing] = useState(false)
  const conversationMessageStatesRef = useRef(conversationMessageStates)
  const conversationsRef = useRef(conversations)
  const removedConversationIdsRef = useRef<Set<string>>(new Set())
  const removedConversationsRef = useRef<Map<string, ClientConversation>>(
    new Map()
  )
  const conversationSnapshotSequenceRef = useRef(0)
  const entitySnapshotGenerationRef = useRef(0)
  const conversationAccountIdRef = useRef<string | null>(null)
  const conversationAccountGenerationRef = useRef(0)
  const mountedRef = useRef(true)
  const bootstrapGenerationRef = useRef(0)
  const { applyConversationMessageRetention, registerConversationMessageView } =
    useConversationMessageRetention()

  useEffect(() => {
    mountedRef.current = true

    return () => {
      mountedRef.current = false
      bootstrapGenerationRef.current += 1
    }
  }, [])

  const handleError = useCallback(
    (error: unknown, fallbackMessage: string) => {
      const requestError =
        error instanceof ClientDataRequestError
          ? error
          : new ClientDataRequestError(fallbackMessage)

      if (requestError.status === 401 || requestError.code === "unauthorized") {
        if (!mountedRef.current) {
          return requestError
        }

        setAuthenticated(false)
        conversationAccountIdRef.current = null
        clearConversationRemovalState(
          removedConversationIdsRef.current,
          removedConversationsRef.current
        )
        ++conversationSnapshotSequenceRef.current
        setConversations([])
        setConversationMessageStates({})
        conversationAccountGenerationRef.current++
        setMe(null)
        navigate("/login", { replace: true })
      }

      return requestError
    },
    [navigate, setAuthenticated]
  )

  const profiles = useUserProfiles(handleError)
  const {
    usersById,
    getUser,
    ensureUsers,
    cacheUserProfiles,
    invalidateUsers,
    updateUserPresence,
    sdkPresence,
    removeUser,
    resetOnlineUsers,
  } = profiles
  const {
    contacts,
    contactApps,
    visibleContactGroups,
    contactsLoading,
    contactsRefreshing,
    contactsError,
    refreshContacts,
    resetDirectory,
    setContactApps,
    setContactGroups,
  } = useDirectory({
    profiles,
    setMe,
    handleError,
    mountedRef,
    entitySnapshotGenerationRef,
    conversationAccountGenerationRef,
  })
  const lookup = useMemo(
    () => ({ ensureUsers, usersById }),
    [ensureUsers, usersById]
  )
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
  useLayoutEffect(() => {
    conversationMessageStatesRef.current = visibleConversationMessageStates
  }, [visibleConversationMessageStates])

  useEffect(() => {
    conversationsRef.current = visibleConversations
  }, [visibleConversations])

  useEffect(() => {
    const userIds = conversations.flatMap((conversation) =>
      conversationUserIDs(conversation)
    )
    if (userIds.length > 0) void ensureUsers(userIds).catch(() => undefined)
  }, [conversations, ensureUsers])

  useEffect(() => {
    const userIds = Object.values(conversationMessageStates).flatMap((state) =>
      state.messages.flatMap(messageUserIDs)
    )
    if (userIds.length > 0) void ensureUsers(userIds).catch(() => undefined)
  }, [conversationMessageStates, ensureUsers])

  const applyEntitySnapshot = useCallback(
    (
      snapshot: Awaited<ReturnType<typeof resolveClientEntities>>,
      entities: EntityReference[],
      isCurrent: (entity: EntityReference) => boolean
    ) => {
      entitySnapshotGenerationRef.current += 1
      const generation = conversationAccountGenerationRef.current
      const valid = (entity: EntityReference) =>
        mountedRef.current &&
        generation === conversationAccountGenerationRef.current &&
        isCurrent(entity) &&
        (entity.type !== "group" ||
          snapshot.versions[entityKey(entity)] === undefined ||
          (conversationsRef.current.find((item) => item.id === entity.id)
            ?.entityRevision ?? 0) <= snapshot.versions[entityKey(entity)])
      const wanted = new Set(entities.filter(valid).map(entityKey))
      for (const user of snapshot.users) {
        if (!wanted.has(`user:${user.id}`)) continue
        if ((getUser(user.id)?.entityRevision ?? 0) > user.entityRevision)
          continue
        cacheUserProfiles([user], user.updatedAt)
        setMe((me) =>
          me?.id === user.id && valid({ type: "user", id: user.id })
            ? {
                ...me,
                avatar: user.avatar,
                email: user.email,
                name: user.name,
                nickname: user.nickname,
                phone: user.phone,
              }
            : me
        )
      }
      for (const entity of snapshot.removed) {
        if (entity.type !== "user" || !wanted.has(entityKey(entity))) continue
        removeUser(entity.id)
      }
      const replace = <T extends { id: string; entityRevision?: number }>(
        type: EntityReference["type"],
        old: T[],
        fresh: T[]
      ) => {
        const accepted = (id: string) =>
          wanted.has(`${type}:${id}`) && valid({ type, id })
        return [
          ...old.filter((item) => !accepted(item.id)),
          ...fresh
            .filter((item) => accepted(item.id))
            .map((item) =>
              preserveEntityMetadata(
                old.find((value) => value.id === item.id),
                item
              )
            ),
        ]
      }
      setContactApps((current) => replace("app", current, snapshot.apps))
      setContactGroups((current) => replace("group", current, snapshot.groups))
      const removedIds = new Set(
        entities
          .filter(
            (entity) =>
              entity.type === "group" &&
              valid(entity) &&
              !snapshot.conversations.some((item) => item.id === entity.id)
          )
          .map((entity) => entity.id)
      )
      for (const item of conversationsRef.current)
        if (item.topic && removedIds.has(item.topic.parentConversationId))
          removedIds.add(item.id)
      if (removedIds.size)
        setConversationMessageStates((current) =>
          Object.fromEntries(
            Object.entries(current).filter(([id]) => !removedIds.has(id))
          )
        )
      ++conversationSnapshotSequenceRef.current
      setConversations((current) => {
        let next = current
        for (const entity of entities) {
          if (entity.type !== "group" || !valid(entity)) continue
          const incoming = snapshot.conversations.find(
            (item) => item.id === entity.id
          )
          if (!incoming) {
            const removed = new Set([entity.id])
            for (const item of next)
              if (item.topic && removed.has(item.topic.parentConversationId))
                removed.add(item.id)
            for (const id of removed) removedConversationIdsRef.current.add(id)
            next = next.filter((item) => !removed.has(item.id))
            continue
          }
          removedConversationIdsRef.current.delete(entity.id)
          const existing = next.find((item) => item.id === entity.id)
          const value = existing
            ? {
                ...existing,
                entityRevision: incoming.entityRevision,
                announcement: incoming.announcement,
                avatar: incoming.avatar,
                canSend: incoming.canSend,
                memberCount: incoming.memberCount,
                members: incoming.members,
                name: incoming.name,
                visibility: incoming.visibility,
              }
            : incoming
          next = mergeConversationSnapshot(
            next,
            [value],
            removedConversationIdsRef.current
          ).map((item) =>
            item.topic?.parentConversationId === entity.id
              ? {
                  ...item,
                  avatar: value.avatar,
                  members: value.members,
                  entityRevision: value.entityRevision,
                  canSend: !item.topic.archived && value.canSend !== false,
                  topic: { ...item.topic, parentConversationName: value.name },
                }
              : item
          )
        }
        return next
      })
      return {
        syncedGroups: entities
          .filter(
            (entity) =>
              entity.type === "group" &&
              valid(entity) &&
              snapshot.conversations.some((item) => item.id === entity.id)
          )
          .map((entity) => entity.id),
      }
    },
    [cacheUserProfiles, getUser, removeUser, setContactApps, setContactGroups]
  )

  const refreshMe = useCallback(async () => {
    const entityGeneration = entitySnapshotGenerationRef.current
    const accountId = conversationAccountIdRef.current
    const isInitialLoad = me === null
    setMeError(null)
    setMeLoading(isInitialLoad)
    setMeRefreshing(!isInitialLoad)

    try {
      const user = sdk
        ? {
            ...(await sdk.client.account.getMe()),
            createdAt: me?.createdAt ?? "",
            lastOnlineAt: me?.lastOnlineAt ?? null,
            status: "active" as const,
          }
        : await getCurrentClientUser()
      if (
        entityGeneration !== entitySnapshotGenerationRef.current ||
        accountId !== conversationAccountIdRef.current
      )
        return
      setMe(user)
      cacheUserProfiles([
        {
          avatar: user.avatar,
          email: user.email,
          id: user.id,
          lastOnlineAt: user.lastOnlineAt,
          name: user.name,
          nickname: user.nickname,
          online: true,
          phone: user.phone,
          type: "user",
        },
      ])
    } catch (error) {
      const requestError = handleError(error, "加载当前用户失败")
      setMeError(requestError)
      throw requestError
    } finally {
      setMeLoading(false)
      setMeRefreshing(false)
    }
  }, [cacheUserProfiles, handleError, me, sdk])

  const refreshConversations = useCallback(async () => {
    const sequence = ++conversationSnapshotSequenceRef.current
    try {
      if (sdk) {
        const snapshot = cards(
          await sdk.client.conversations.list({ refresh: true })
        )
        if (sequence === conversationSnapshotSequenceRef.current)
          setConversations(snapshot)
        return snapshot
      }
      const snapshot = await listClientConversations(undefined, {
        includeConversationId: includedConversationIdRef.current,
      })
      if (
        !isLatestConversationSnapshot(
          sequence,
          conversationSnapshotSequenceRef.current
        )
      )
        return
      setConversations((current) =>
        mergeConversationSnapshot(
          current,
          snapshot,
          removedConversationIdsRef.current
        )
      )
      return snapshot
    } catch (error) {
      throw handleError(error, "加载会话列表失败")
    }
  }, [handleError, sdk])

  const refreshRestoredConversation = useCallback(
    async (conversationId: string) => {
      removedConversationIdsRef.current.delete(conversationId)
      const cachedConversation =
        removedConversationsRef.current.get(conversationId)
      removedConversationsRef.current.delete(conversationId)
      if (cachedConversation) {
        setConversations((current) =>
          mergeConversationSnapshot(current, [cachedConversation])
        )
      }
      await refreshConversations()
    },
    [refreshConversations]
  )

  const updateConversationMessageState = useCallback(
    (
      conversationId: string,
      updater: (
        state: ClientConversationMessageState
      ) => ClientConversationMessageState
    ) => {
      setConversationMessageStates((currentStates) => {
        const previousState =
          currentStates[conversationId] ?? createConversationMessageState()
        const updatedState = updater(previousState)
        const nextState = applyConversationMessageRetention(
          conversationId,
          updatedState
        )

        return {
          ...currentStates,
          [conversationId]: nextState,
        }
      })
    },
    [applyConversationMessageRetention]
  )

  const sdkChat = useSdkChat(
    sdk?.client,
    updateConversationMessageState,
    registerConversationMessageView,
    conversationMessageStatesRef
  )
  const consumeConversationMessageFocus = useCallback(
    (conversationId: string, requestKey: number) => {
      updateConversationMessageState(conversationId, (currentState) =>
        currentState.focus?.requestKey === requestKey
          ? { ...currentState, focus: null }
          : currentState
      )
    },
    [updateConversationMessageState]
  )

  const compactConversationMessages = useCallback((conversationId: string) => {
    if (!conversationId) {
      return
    }

    setConversationMessageStates((currentStates) => {
      const currentState = currentStates[conversationId]
      if (!currentState) {
        return currentStates
      }
      const nextState = compactConversationMessageState(currentState)
      return nextState === currentState
        ? currentStates
        : { ...currentStates, [conversationId]: nextState }
    })
  }, [])

  const applyConversationMessageToList = useCallback(
    (
      message: ClientMessage,
      options: { countUnread?: boolean; markRead?: boolean } = {}
    ) => {
      const conversationExists = conversationsRef.current.some(
        (conversation) => conversation.id === message.conversationId
      )

      setConversations((currentConversations) => {
        const conversation = currentConversations.find(
          (currentConversation) =>
            currentConversation.id === message.conversationId
        )

        if (!conversation) {
          return currentConversations
        }

        if (message.seq < conversation.lastMessageSeq) {
          return currentConversations
        }

        const shouldIncrementUnread =
          Boolean(options.countUnread) &&
          message.seq > conversation.lastMessageSeq &&
          message.seq > conversation.lastReadSeq
        const updatedConversation: ClientConversation = {
          ...conversation,
          lastMessageAt: message.createdAt,
          lastMessageId: message.id,
          lastMessageSeq: message.seq,
          lastMessageSender: getConversationLastMessageSender(
            conversation,
            message
          ),
          lastMessageSummary: getMessageSummary(message),
          lastReadSeq: options.markRead
            ? Math.max(conversation.lastReadSeq, message.seq)
            : conversation.lastReadSeq,
          unreadCount: options.markRead
            ? Math.max(
                0,
                Math.max(conversation.lastMessageSeq, message.seq) -
                  Math.max(conversation.lastReadSeq, message.seq)
              )
            : shouldIncrementUnread
              ? conversation.unreadCount + 1
              : conversation.unreadCount,
        }

        return orderConversations([
          updatedConversation,
          ...currentConversations.filter(
            (currentConversation) =>
              currentConversation.id !== message.conversationId
          ),
        ])
      })

      if (!conversationExists) {
        void refreshConversations().catch(() => undefined)
      }
    },
    [refreshConversations]
  )

  const updateConversationLastMessage = useCallback(
    (message: ClientMessage) => {
      applyConversationMessageToList(message)
    },
    [applyConversationMessageToList]
  )

  const saveLatestCachedMessage = useCallback((message: ClientMessage) => {
    setLatestCachedMessages((current) => {
      const cached = current[message.conversationId]
      return cached && cached.seq >= message.seq
        ? current
        : { ...current, [message.conversationId]: message }
    })
  }, [])

  const rememberConversationMessage = useCallback(
    (message: ClientMessage) => {
      if (sdk) return
      saveLatestCachedMessage(message)
      applyConversationMessageToList(message)
    },
    [applyConversationMessageToList, saveLatestCachedMessage, sdk]
  )

  const getLatestCachedMessage = useCallback(
    (conversationId: string) => latestCachedMessages[conversationId],
    [latestCachedMessages]
  )

  const getConversationLatestSeq = useCallback(
    (conversationId: string) =>
      conversationsRef.current.find(
        (conversation) => conversation.id === conversationId
      )?.lastMessageSeq ?? 0,
    []
  )
  const updateTopicSourcePreview = useCallback((message: ClientMessage) => {
    const topicConversation = conversationsRef.current.find(
      (conversation) =>
        conversation.id === message.conversationId &&
        conversation.type === "topic"
    )
    const topic = topicConversation?.topic
    if (!topic || message.sender.type === "system") {
      return
    }

    setConversationMessageStates((currentStates) => {
      const parentState = currentStates[topic.parentConversationId]
      if (!parentState) {
        return currentStates
      }
      let changed = false
      const messages = parentState.messages.map((sourceMessage) => {
        if (
          sourceMessage.id !== topic.sourceMessageId ||
          !sourceMessage.topic
        ) {
          return sourceMessage
        }
        const existingReplies = (
          sourceMessage.topic.recentReplies ?? []
        ).filter((reply) => reply.id !== message.id)
        const recentReplies =
          message.body.type === "revoked"
            ? existingReplies
            : [
                ...existingReplies,
                {
                  createdAt: message.createdAt,
                  id: message.id,
                  sender: message.sender,
                  summary: getMessageSummary(message),
                },
              ].slice(-3)
        changed = true
        return {
          ...sourceMessage,
          topic: { ...sourceMessage.topic, recentReplies },
        }
      })
      return changed
        ? {
            ...currentStates,
            [topic.parentConversationId]: { ...parentState, messages },
          }
        : currentStates
    })
  }, [])

  const mergeIncomingConversationMessage = useCallback(
    (
      message: ClientMessage,
      options: { markLoaded?: boolean; updateList?: boolean } = {}
    ) => {
      updateConversationMessageState(message.conversationId, (state) => {
        if (!state.loaded && !options.markLoaded && !state.messages.length)
          return state
        if (
          state.viewMode === "history" &&
          message.seq > (state.page?.newestSeq ?? 0)
        ) {
          const isNewLatestMessage = message.seq > state.latestKnownSeq
          return {
            ...state,
            error: null,
            latestKnownSeq: Math.max(state.latestKnownSeq, message.seq),
            pendingLatestMessageCount:
              state.pendingLatestMessageCount + (isNewLatestMessage ? 1 : 0),
          }
        }
        const messages = mergeConversationMessages(state.messages, [message])

        return {
          ...state,
          error: null,
          latestKnownSeq: Math.max(state.latestKnownSeq, message.seq),
          loaded: options.markLoaded ? true : state.loaded,
          messages,
          page:
            state.viewMode === "history"
              ? state.page
              : updatePageWithMessage(state.page, messages),
        }
      })
      updateTopicSourcePreview(message)
      if (options.updateList !== false) {
        rememberConversationMessage(message)
      }
    },
    [
      rememberConversationMessage,
      updateConversationMessageState,
      updateTopicSourcePreview,
    ]
  )

  const respondToChoice = useCallback<
    ClientDataContextValue["respondToChoice"]
  >(
    async (conversationId, messageId, optionIds) => {
      if (!sdk) throw new Error("请在聊天主窗口操作")
      try {
        const response = await sdk.client.messages.vote({
          conversationId,
          messageId,
          optionIds,
        })
        normalizeChoiceResponse(response, conversationId, messageId)
      } catch (error) {
        throw handleError(error, "提交选择失败")
      }
    },
    [sdk, handleError]
  )

  const setMessageReaction = useCallback<
    ClientDataContextValue["setMessageReaction"]
  >(
    async (conversationId, messageId, text, reacted) => {
      if (!sdk) throw new Error("请在聊天主窗口操作")
      return normalizeReactionResponse(
        await sdk.client.messages.react({
          conversationId,
          messageId,
          text,
          reacted,
        })
      )
    },
    [sdk]
  )

  const updateConversationLastMentionedSeq = useCallback(
    (conversationId: string, lastMentionedSeq: number) => {
      if (!conversationId || lastMentionedSeq <= 0) {
        return
      }

      setConversations((currentConversations) =>
        currentConversations.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                lastMentionedSeq: Math.max(
                  conversation.lastMentionedSeq,
                  lastMentionedSeq
                ),
              }
            : conversation
        )
      )
    },
    []
  )

  const updateConversationLastChoiceSeq = useCallback(
    (conversationId: string, lastChoiceSeq: number) => {
      if (!conversationId || lastChoiceSeq <= 0) {
        return
      }

      setConversations((currentConversations) =>
        currentConversations.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                lastChoiceSeq: Math.max(
                  conversation.lastChoiceSeq,
                  lastChoiceSeq
                ),
              }
            : conversation
        )
      )
    },
    []
  )

  const updateConversationLastReadSeq = useCallback(
    (conversationId: string, lastReadSeq: number) => {
      setConversations((current) =>
        current.map((conversation) => {
          if (
            conversation.id !== conversationId ||
            lastReadSeq <= conversation.lastReadSeq
          )
            return conversation
          const nextReadSeq = lastReadSeq
          return {
            ...conversation,
            lastReadSeq: nextReadSeq,
            unreadCount: Math.max(0, conversation.lastMessageSeq - nextReadSeq),
          }
        })
      )
    },
    []
  )

  const updateConversationPinned = useCallback(
    (conversationId: string, pinned: boolean) => {
      if (!conversationId) {
        return
      }
      setConversations((currentConversations) =>
        orderConversations(
          currentConversations.map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, pinned }
              : conversation
          )
        )
      )
    },
    []
  )

  const setConversationPinned = useCallback(
    async (conversationId: string, pinned: boolean) => {
      try {
        if (!sdk) throw new Error("请在聊天主窗口操作")
        await sdk.client.conversations.pin(conversationId, pinned)
      } catch (error) {
        throw handleError(error, pinned ? "置顶会话失败" : "取消置顶失败")
      }
    },
    [handleError, sdk]
  )

  const updateConversationMuted = useCallback(
    (conversationId: string, muted: boolean) => {
      if (!conversationId) {
        return
      }
      setConversations((currentConversations) =>
        currentConversations.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, notificationMuted: muted }
            : conversation
        )
      )
    },
    []
  )

  const setConversationMuted = useCallback(
    async (conversationId: string, muted: boolean) => {
      try {
        if (!sdk) throw new Error("请在聊天主窗口操作")
        await sdk.client.conversations.mute(conversationId, muted)
      } catch (error) {
        throw handleError(
          error,
          muted ? "开启消息免打扰失败" : "取消消息免打扰失败"
        )
      }
    },
    [handleError, sdk]
  )

  const updateMessageTopic = useCallback(
    (
      parentConversationId: string,
      sourceMessageId: string,
      topic: Pick<ClientMessageTopic, "archived" | "conversationId">
    ) => {
      setConversations((currentConversations) =>
        topic.archived
          ? currentConversations.filter(
              (conversation) => conversation.id !== topic.conversationId
            )
          : currentConversations.map((conversation) =>
              conversation.id === topic.conversationId && conversation.topic
                ? {
                    ...conversation,
                    topic: { ...conversation.topic, archived: false },
                  }
                : conversation
            )
      )
      setConversationMessageStates((currentStates) => {
        const state = currentStates[parentConversationId]
        if (!state) {
          return currentStates
        }
        let changed = false
        const messages = state.messages.map((message) => {
          if (message.id !== sourceMessageId) {
            return message
          }
          changed = true
          return {
            ...message,
            topic: {
              ...message.topic,
              ...topic,
              recentReplies: message.topic?.recentReplies ?? [],
            },
          }
        })
        return changed
          ? {
              ...currentStates,
              [parentConversationId]: { ...state, messages },
            }
          : currentStates
      })
    },
    []
  )

  const markConversationRead = useCallback(
    async (
      conversationId: string,
      options: MarkConversationReadOptions = {}
    ) => {
      if (!conversationId) {
        return
      }

      try {
        const state = conversationMessageStatesRef.current[conversationId]
        if (
          !sdk ||
          !state?.page ||
          state.viewMode === "history" ||
          state.page.hasMoreAfter
        )
          return
        const seq = Math.min(
          options.upToSeq ?? state.page.newestSeq,
          state.page.newestSeq,
          getConversationLatestSeq(conversationId)
        )
        if (seq > 0)
          await sdk.client.conversations.markRead(conversationId, seq)
      } catch (error) {
        throw handleError(error, "标记会话已读失败")
      }
    },
    [handleError, sdk, getConversationLatestSeq]
  )

  const {
    addGroupConversationMembers,
    createGroupConversation,
    dissolveGroupConversation,
    joinGroupConversation,
    leaveGroupConversation,
    openAppConversation,
    openDirectConversation,
    removeConversation,
    restoreConversation,
    removeGroupConversationMember,
    revokeConversationMessage,
    setGroupConversationPrivate,
    setGroupConversationPublic,
    updateGroupConversationAvatar,
    updateGroupConversationAnnouncement,
    updateGroupConversationName,
  } = useConversationActions({
    workspace,
    handleError,
    navigate,
    setConversationMessageStates,
    setConversations,
    onConversationRemoved: (conversationId) => {
      const conversation = conversationsRef.current.find(
        (item) => item.id === conversationId
      )
      if (conversation) {
        removedConversationsRef.current.set(conversationId, conversation)
      }
      removedConversationIdsRef.current.add(conversationId)
    },
    onConversationUpserted: (conversationId) => {
      removedConversationIdsRef.current.delete(conversationId)
      removedConversationsRef.current.delete(conversationId)
    },
  })

  const dismissConversation = useCallback(
    async (conversationId: string) => {
      try {
        if (!sdk) throw new Error("请在聊天主窗口操作")
        await sdk.client.conversations.dismiss(conversationId)
      } catch (error) {
        throw handleError(error, "删除对话失败")
      }
    },
    [handleError, sdk]
  )

  const bootstrap = useCallback(async () => {
    const entityGeneration = entitySnapshotGenerationRef.current
    const conversationSnapshotSequence =
      ++conversationSnapshotSequenceRef.current
    const generation = ++bootstrapGenerationRef.current
    const isCurrent = () =>
      mountedRef.current && bootstrapGenerationRef.current === generation

    try {
      const [nextMe, nextConversations] = await Promise.all([
        sdk
          ? Promise.resolve({
              ...sdk.identity.user,
              createdAt: "",
              lastOnlineAt: null,
              status: "active" as const,
            })
          : workspace
            ? restoreWorkspaceUser()
            : getCurrentClientUser(),
        shouldLoadConversations
          ? sdk
            ? sdk.client.conversations.list().then(cards)
            : listClientConversations(undefined, {
                includeConversationId: includedConversationIdRef.current,
              })
          : Promise.resolve([]),
      ])
      if (!isCurrent()) return
      if (entityGeneration === entitySnapshotGenerationRef.current)
        setMe(nextMe)
      cacheUserProfiles([
        {
          avatar: nextMe.avatar,
          email: nextMe.email,
          id: nextMe.id,
          lastOnlineAt: nextMe.lastOnlineAt,
          name: nextMe.name,
          nickname: nextMe.nickname,
          online: true,
          phone: nextMe.phone,
          type: "user",
        },
      ])
      const accountChanged = shouldReplaceConversationSnapshot(
        conversationAccountIdRef.current,
        nextMe.id
      )
      if (accountChanged) {
        conversationAccountIdRef.current = nextMe.id
        conversationAccountGenerationRef.current += 1
        clearConversationRemovalState(
          removedConversationIdsRef.current,
          removedConversationsRef.current
        )
        ++conversationSnapshotSequenceRef.current
        setConversations(
          sdk ? nextConversations : orderConversations(nextConversations)
        )
      } else if (
        isLatestConversationSnapshot(
          conversationSnapshotSequence,
          conversationSnapshotSequenceRef.current
        )
      ) {
        setConversations((current) =>
          mergeConversationSnapshot(
            current,
            nextConversations,
            removedConversationIdsRef.current
          )
        )
      }
      setConversationMessageStates((currentStates) =>
        mergeBootstrapConversationMessageStates(
          currentStates,
          {},
          accountChanged
        )
      )
      if (accountChanged) setLatestCachedMessages({})
      setBootstrapState("ready")
    } catch (error) {
      if (!isCurrent()) return
      const requestError = handleError(error, "加载工作区失败")

      if (!isCurrent()) return
      setBootstrapError(requestError)
      setBootstrapState("error")
    } finally {
      if (isCurrent()) {
        setMeLoading(false)
      }
    }
  }, [cacheUserProfiles, handleError, shouldLoadConversations, workspace, sdk])

  useEffect(() => {
    if (!sdk || bootstrapState !== "ready") return
    return sdk.client.conversations.watch(
      {},
      (rows) => {
        conversationSnapshotSequenceRef.current++
        setConversations(cards(rows))
        for (const row of rows)
          sdkChat?.setHistoryFloor(row.id, row.history_visible_from_seq)
      },
      () => toast.error("会话更新失败")
    )
  }, [sdk, bootstrapState, sdkChat])

  const refreshOwnProfile = useEffectEvent(() => {
    void refreshMe().catch(() => undefined)
  })
  useEffect(() => {
    if (!sdk) return
    const presence = sdkPresence.current
    const stop = sdk.client.subscribe((event) => {
      if (event.name === "profiles.changed" && event.data.kind === "users") {
        invalidateUsers([...event.data.ids, ...event.data.removed])
      } else if (
        event.name === "profiles.invalidated" &&
        (event.data.scope === "users" || event.data.type === "user")
      ) {
        if (event.data.id === sdk.identity.user.id) refreshOwnProfile()
        else invalidateUsers([event.data.id])
      } else if (event.name === "presence.changed") {
        const { kind, id, online, last_online_at } = event.data
        if (online == null) presence.delete(kind + ":" + id)
        else
          presence.set(kind + ":" + id, {
            online,
            lastOnlineAt: last_online_at ?? null,
          })
        if (kind === "user") updateUserPresence(id, !!online, last_online_at)
        else
          setContactApps((rows) =>
            rows.map((row) =>
              row.id === id ? { ...row, online: online ?? undefined } : row
            )
          )
      } else if (event.name === "presence.reset") {
        presence.clear()
        resetOnlineUsers()
        setContactApps((rows) =>
          rows.map((row) => ({ ...row, online: undefined }))
        )
      }
    })
    return () => {
      stop()
      presence.clear()
    }
  }, [
    sdk,
    invalidateUsers,
    updateUserPresence,
    resetOnlineUsers,
    sdkPresence,
    setContactApps,
  ])

  const needsProjectList =
    !location.pathname.startsWith("/tasks/") &&
    (!sdk || location.pathname.startsWith("/projects"))

  const retryBootstrap = useCallback(async () => {
    setBootstrapError(null)
    setBootstrapState("loading")
    setConversations([])
    setConversationMessageStates({})
    setLatestCachedMessages({})
    resetDirectory()
    setMeError(null)
    setMeLoading(true)
    setMeRefreshing(false)

    await bootstrap()
  }, [bootstrap, resetDirectory])

  useEffect(() => {
    let active = true

    void Promise.resolve().then(() => {
      if (active) {
        return bootstrap()
      }

      return undefined
    })

    return () => {
      active = false
    }
  }, [bootstrap])

  useEffect(() => {
    if (
      bootstrapState !== "ready" ||
      !shouldLoadConversations ||
      !includedConversationId ||
      sdk
    ) {
      return
    }
    void refreshConversations().catch(() => undefined)
  }, [
    bootstrapState,
    includedConversationId,
    refreshConversations,
    shouldLoadConversations,
    sdk,
  ])

  const getVisibleConversation = useCallback(
    (conversationId: string) =>
      visibleConversations.find(
        (conversation) => conversation.id === conversationId
      ) ?? null,
    [visibleConversations]
  )

  const getVisibleConversationMessageState = useCallback(
    (conversationId: string) =>
      visibleConversationMessageStates[conversationId] ??
      emptyConversationMessageState,
    [visibleConversationMessageStates]
  )

  if (bootstrapState === "loading") {
    return <ClientLoadingPage />
  }

  if (bootstrapState === "error") {
    return (
      <ClientDataErrorPage
        message={bootstrapError?.message ?? "加载工作区失败"}
        onRetry={() => void retryBootstrap()}
      />
    )
  }

  if (!me) {
    return <ClientLoadingPage />
  }

  const value: ClientDataContextValue = {
    applyEntitySnapshot,
    addGroupConversationMembers,
    contactApps,
    contactGroups: visibleContactGroups,
    compactConversationMessages,
    consumeConversationMessageFocus,
    conversations: visibleConversations,
    contacts,
    contactsError,
    contactsLoading,
    contactsRefreshing,
    createGroupConversation,
    dissolveGroupConversation,
    dismissConversation,
    ensureUsers,
    foregroundConversationId,
    getConversation: getVisibleConversation,
    getConversationMessageState: getVisibleConversationMessageState,
    getLatestCachedMessage,
    getUser,
    invalidateUsers,
    joinGroupConversation,
    leaveGroupConversation,
    markConversationRead,
    setConversationPinned,
    setConversationMuted,
    me,
    meError,
    meLoading,
    meRefreshing,
    mergeIncomingConversationMessage,
    openAppConversation,
    openDirectConversation,
    respondToChoice,
    refreshConversations,
    refreshRestoredConversation,
    refreshContacts,
    refreshMe,
    removeConversation,
    restoreConversation,
    removeGroupConversationMember,
    revokeConversationMessage,
    setMessageReaction,
    setForegroundConversationId,
    setGroupConversationPrivate,
    setGroupConversationPublic,
    updateConversationLastMessage,
    updateConversationLastMentionedSeq,
    updateConversationLastChoiceSeq,
    updateConversationLastReadSeq,
    updateConversationPinned,
    updateConversationMuted,
    updateMessageTopic,
    updateGroupConversationAvatar,
    updateGroupConversationAnnouncement,
    updateGroupConversationName,
    updateUserPresence,
    usersById,
    ...(sdkChat?.actions ??
      workspaceMessageActions(registerConversationMessageView)),
  }

  return (
    <ClientDataContext.Provider value={value}>
      <ClientProfileProvider
        contactApps={contactApps}
        contacts={contacts}
        me={me}
        openAppConversation={openAppConversation}
        openDirectConversation={openDirectConversation}
        usersById={usersById}
      >
        <CurrentUserContext.Provider value={me}>
          <UserLookupContext.Provider value={lookup}>
            <ProjectProvider
              key={me.id}
              active={needsProjectList}
              handleError={handleError}
            >
              {children}
            </ProjectProvider>
          </UserLookupContext.Provider>
        </CurrentUserContext.Provider>
      </ClientProfileProvider>
    </ClientDataContext.Provider>
  )
}

function getConversationLastMessageSender(
  conversation: ClientConversation,
  message: ClientMessage
): ClientConversation["lastMessageSender"] {
  if (message.sender.type === "system") {
    return { id: "", name: "系统", nickname: "", type: "system" }
  }

  const member = conversation.members?.find(
    (candidate) =>
      candidate.type === message.sender.type &&
      candidate.id === message.sender.id
  )
  return {
    id: message.sender.id,
    name: member?.name ?? "",
    nickname: member?.nickname ?? "",
    type: message.sender.type,
  }
}

function ClientDataErrorPage({
  message,
  onRetry,
}: {
  message: string
  onRetry: () => void
}) {
  return (
    <div className="flex h-svh items-center justify-center bg-background px-4 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <h1 className="text-base font-medium">工作区加载失败</h1>
        <p className="text-sm text-muted-foreground">{message}</p>
        <Button onClick={onRetry} type="button" variant="outline">
          重试
        </Button>
      </div>
    </div>
  )
}
