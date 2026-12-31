import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router"
import type { Href } from "expo-router"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useConversationBack } from "./use-conversation-back"
import { View } from "react-native"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import { MOBILE_PERF_ENABLED, recordConversationNavigation } from "@/diagnostics/mobile-perf"
import { XGUIButton } from "@/xgui"
import type { ClientConversation } from "@/core/models"
import {
  buildConversationDetailsHref,
  buildConversationHref,
  buildTopicConversationHref,
} from "@/navigation/conversations"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { SDKConversationList } from "@/features/messages/sdk-messages-screen"
import { SDKConversation } from "@/features/conversation/sdk-conversation-screen"
import { observeActiveCard } from "@/features/messages/sdk-conversation-model"
import { useConnectionLabel, useSessionScope } from "@/providers/sdk-workspace"
import { ChatDetails } from "@/features/conversation-details/sdk-chat-details"
import { DirectControls } from "@/features/conversation-details/direct-controls"
import { SDKMessageSearch } from "@/features/search/sdk-message-search"
import { useSDKMentions } from "@/features/conversation/composer/use-mentions"

export function useOpenConversation(session: SDKSession, replace = false) {
  const router = useRouter()
  const navigation = useNavigation()
  const scope = useSessionScope()
  const opening = useRef(false)
  useFocusEffect(
    useCallback(() => {
      opening.current = false
    }, []),
  )
  return (card: ClientConversation, messageId?: string) => {
    if (opening.current || !navigation.isFocused() || !scope?.isCurrent(session)) return
    const parent = card.topic?.parentConversationId
    const href = parent
      ? buildTopicConversationHref(parent, card.id)
      : buildConversationHref(card.id)
    opening.current = true
    try {
      if (messageId && typeof href !== "string")
        router.push({ ...href, params: { ...href.params, messageId } } as Href)
      else if (replace) router.replace(href)
      else router.push(href)
      return true
    } catch (error) {
      opening.current = false
      throw error
    }
  }
}

export function SDKSearchRoute({ session }: { session: SDKSession }) {
  const router = useRouter()
  const open = useOpenConversation(session)
  return (
    <SDKMessageSearch
      inline
      session={session}
      onOpen={open}
      onClose={() => (router.canGoBack() ? router.back() : router.replace("/messages"))}
    />
  )
}

export function SDKMessagesTab({ session }: { session: SDKSession }) {
  const connection = useConnectionLabel()
  const focused = useIsFocused()
  const router = useRouter()
  const open = useOpenConversation(session)
  return (
    <SDKConversationList
      session={session}
      tabFocused={focused}
      connection={connection}
      onOpen={(card) => {
        if (open(card) && MOBILE_PERF_ENABLED) {
          const { serverId: id, serverUrl: url, userId } = session.account
          recordConversationNavigation({ id, url, userId }, card.id)
        }
      }}
      onSearch={() => router.push("/search")}
    />
  )
}

export function SDKConversationRoute({
  session,
  report = false,
  details = false,
}: {
  session: SDKSession
  details?: boolean
  report?: boolean
}) {
  const { conversationId, parentConversationId, messageId } = useLocalSearchParams<{
    messageId?: string
    conversationId?: string
    parentConversationId?: string
  }>()
  const id = typeof conversationId === "string" ? conversationId : ""
  const parent = typeof parentConversationId === "string" ? parentConversationId : undefined
  const target = !details && !report && typeof messageId === "string" ? messageId : ""
  return (
    <ActiveConversation
      key={JSON.stringify([id, parent, target])}
      target={target}
      session={session}
      id={id}
      parent={parent}
      details={details}
      report={report}
    />
  )
}

// 读取会话和首屏消息共用同一个截止时间，切换页面内容时不重新等 500ms。
function ConversationLoading({ startedAt }: { startedAt: number }) {
  const showAt = startedAt + 500
  const [visible, setVisible] = useState(() => Date.now() >= showAt)
  useEffect(() => {
    if (visible) return
    const timer = setTimeout(() => setVisible(true), Math.max(0, showAt - Date.now()))
    return () => clearTimeout(timer)
  }, [showAt, visible])
  return visible ? <ContentState loading message="正在读取会话" /> : <View style={{ flex: 1 }} />
}

function ActiveConversation({
  target,
  report,
  session,
  id,
  parent,
  details,
}: {
  session: SDKSession
  id: string
  parent?: string
  details: boolean
  target: string
  report: boolean
}) {
  const router = useRouter()
  const open = useOpenConversation(session, details)
  const focused = useIsFocused()
  const focus = useMemo(() => ({ focused }), [focused])
  const [verified, setVerified] = useState<typeof focus>()
  const backRef = useRef<(() => void) | null>(null)
  const [card, setCard] = useState<ClientConversation | null>()
  const [startedAt, setStartedAt] = useState(Date.now)
  const [attempt, retry] = useState(0)
  const [failure, setFailure] = useState<"network" | "read">()
  useEffect(() => {
    if (!details || !focused || !id) return
    return session.client.subscribe(({ name, data }) => {
      if (name !== "members.revoked" && name !== "group.changed") return
      if (data?.groupId === id && (name === "members.revoked" || data.left))
        router.dismissTo("/messages")
    })
  }, [details, focused, id, session.client, router])
  const back = useCallback(() => {
    if (router.canGoBack()) router.back()
    else router.replace("/messages")
  }, [router])
  useConversationBack(
    focused,
    useCallback(() => {
      if (!backRef.current) return false
      backRef.current()
      return true
    }, []),
  )
  useEffect(() => {
    if (!id) return
    // 保留列表和滚动锚点，覆盖期间仍接收撤权；回到前台须先核对会话才能恢复读写。
    return observeActiveCard(session.client, id, parent, (next, issue) => {
      setFailure(issue)
      setCard(next)
      setVerified(next ? focus : undefined)
    })
  }, [session.client, id, parent, focus, attempt])
  const loading = <ConversationLoading startedAt={startedAt} />
  if (!card) {
    const header = <AppHeader title={report ? "举报" : details ? "聊天详情" : "聊天"} onBackPress={back} />
    if (!details && !report && id && card === undefined && !failure)
      return <>{header}{loading}</>
    return (
      <>
        {header}
        <ContentState
          loading={!!id && card === undefined}
          tone={failure ? "error" : undefined}
          message={
            failure === "network"
              ? "网络连接失败，联网后将自动重试。"
              : failure
                ? "暂时无法读取会话，请重试。"
                : id && card === undefined
                  ? "正在读取会话"
                  : "会话不存在或已无权查看。"
          }
        >
          {failure ? (
            <XGUIButton
              size="mini"
              variant="secondary"
              onPress={() => {
                setFailure(undefined)
                setCard(undefined)
                setStartedAt(Date.now())
                retry((n) => n + 1)
              }}
            >
              重新加载
            </XGUIButton>
          ) : null}
        </ContentState>
      </>
    )
  }
  if (report) {
    const peer =
      card.type === "direct"
        ? card.members?.find(
            (member) => member.type === "user" && member.id !== session.account.userId,
          )
        : undefined
    if (!peer) return <AppHeader title="举报对象不可用" onBackPress={back} />
    return (
      <DirectControls
        key={peer.id}
        session={session}
        conversationId={id}
        peer={peer}
        reportBack={back}
      />
    )
  }
  if (details)
    return <DetailRoute session={session} conversation={card} onClose={back} onOpen={open} />
  return (
    <SDKConversation
      loading={loading}
      initialMessageId={target}
      routeActive={focused && verified === focus}
      backRef={backRef}
      session={session}
      conversation={card}
      onBack={back}
      onOpen={open}
      onDetails={() => router.push(buildConversationDetailsHref(id, parent))}
    />
  )
}

function DetailRoute(props: React.ComponentProps<typeof ChatDetails>) {
  const { conversation } = useSDKMentions(props.session.client, props.conversation)
  return <ChatDetails {...props} inline conversation={conversation} />
}
