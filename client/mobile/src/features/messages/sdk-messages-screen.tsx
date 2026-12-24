import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, AppState, Pressable } from "react-native"
import { AppHeader } from "@/components/navigation/app-header"
import {
  MOBILE_PERF_ENABLED,
  measureMobilePerf,
  recordConversationPressIn,
  recordMobilePerf,
} from "@/diagnostics/mobile-perf"
import { traceMobileStartup } from "@/diagnostics/mobile-startup"
import { Text } from "@/components/mi-sans-text"
import type { ClientConversation } from "@/core/models"
import { MessagesView } from "@/features/messages/messages-view"
import { NetworkFailureDialog } from "@/features/messages/network-failure-dialog"
import { subscribeToMessagesTabReselected } from "@/features/messages/messages-tab-reselect"
import { formatUnreadCount } from "@/features/messages/conversation-list-model"
import { useXGUITheme } from "@/xgui"
import type { ConversationSnapshot, SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { sdkConversationItems } from "./sdk-conversation-model"
import { sdkFailureMessage } from "@/adapters/sdk/failure"
import { needsVerification, unavailableNetwork } from "@/application/session/accounts"
import { DeliveryNotice } from "./delivery-notice"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"
import { useConversationActions } from "./use-conversation-actions"
import { SDKMessageSearch } from "@/features/search/sdk-message-search"

type Snapshot = { rows: ConversationSnapshot[]; revision: number; error?: string; networkFailure?: boolean }

export function SDKConversationList({
  session,
  connection,
  onBack,
  onOpen,
  selectedId,
  tabFocused,
  onSearch,
  onRelogin,
}: {
  onRelogin?: () => Promise<boolean>
  onSearch?: () => void
  session: SDKSession
  connection: string
  onBack?: () => void
  tabFocused?: boolean
  onOpen: (conversation: ClientConversation) => void
  selectedId?: string
}) {
  const { colors } = useXGUITheme()
  const { client, account } = session
  const [server] = useState(() => sdkAvatarServer(account))
  const [revision, refresh] = useState(0)
  const [restarting, setRestarting] = useState(false)
  const warming = useRef<AbortController | null>(null)
  useEffect(() => () => warming.current?.abort(), [client])
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [now, setNow] = useState(() => new Date())
  const [unread, setUnread] = useState(0)
  const [scrollToUnreadRequest, setScrollToUnreadRequest] = useState(0)
  const [contactsOpen, setContactsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const closeContacts = useCallback(() => setContactsOpen(false), [])

  // 四个主页面共用底栏的未读数；仅旧调试面板自行订阅标题。
  const tab = tabFocused !== undefined
  useEffect(() => {
    if (tab) return subscribeToMessagesTabReselected(() => setScrollToUnreadRequest((n) => n + 1))
    return client.conversations.watchUnreadSummary((summary) => setUnread(summary.unmuted))
  }, [client, tab])

  const listVisible = tabFocused !== false && !selectedId && !contactsOpen && !searchOpen
  useEffect(() => {
    if (!listVisible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      const current = new Date()
      const minute = Math.floor(current.getTime() / 60_000)
      setNow((previous) => (Math.floor(previous.getTime() / 60_000) === minute ? previous : current))
      timer = setTimeout(tick, 60_000 - (current.getTime() % 60_000))
    }
    function change(state: string) {
      clearTimeout(timer)
      if (state === "active") tick()
    }
    const subscription = AppState.addEventListener("change", change)
    change(AppState.currentState)
    return () => {
      clearTimeout(timer)
      subscription.remove()
    }
  }, [listVisible])

  useEffect(() => {
    let live = true
    const fail = (error: unknown) => {
      if (!live) return
      setSnapshot((previous) => ({
        rows: previous?.rows ?? [],
        revision,
        networkFailure: !previous?.rows.length && unavailableNetwork(error) && !needsVerification(client),
        error: sdkFailureMessage(error),
      }))
    }
    // 让原列表负责虚拟化；未读定位和话题分组需要完整、同一版本的会话快照。
    try {
      const started = MOBILE_PERF_ENABLED && tab ? performance.now() : undefined
      let initial = true
      if (started !== undefined) traceMobileStartup("sdk.list.start")
      const stop = client.conversations.watch(
        { refresh: revision > 0 },
        (rows) => {
          if (!live) return
          if (initial && started !== undefined) {
            initial = false
            traceMobileStartup("sdk.list.ready", {
              elapsedMs: performance.now() - started,
              count: rows.length,
            })
          }
          setSnapshot({ rows, revision })
        },
        fail,
      )
      return () => {
        live = false
        stop()
      }
    } catch (error) {
      fail(error)
    }
  }, [client, revision, tab])

  const items = useMemo(
    () =>
      measureMobilePerf("messages.build_items_ms", () =>
        sdkConversationItems(snapshot?.rows ?? [], account.userId, now),
      ),
    [snapshot?.rows, account.userId, now],
  )
  useEffect(() => {
    if (MOBILE_PERF_ENABLED && tab) recordMobilePerf("messages.commit")
  })
  useEffect(() => {
    if (!MOBILE_PERF_ENABLED || !tab || !snapshot || snapshot.error) return
    traceMobileStartup("messages.list.commit", {
      count: items.length,
      loaded: items.filter((item) => !!item.conversation.lastMessageId).length,
    })
  }, [tab, snapshot, items])
  const pending = snapshot?.revision !== revision
  const actions = useConversationActions(client, items, listVisible)
  return (
    <>
      {!tab ? (
        <AppHeader
          title={unread ? "消息 (" + formatUnreadCount(unread) + ")" : "消息"}
          onBackPress={onBack}
          backAccessory={
            <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
              {connection === "已连接" ? "SDK" : connection}
            </Text>
          }
          headerAction={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开通讯录"
              hitSlop={10}
              onPress={() => setContactsOpen(true)}
            >
              <Text style={{ color: colors.link, fontSize: 15 }}>通讯录</Text>
            </Pressable>
          }
        />
      ) : null}
      <DeliveryNotice />
      <MessagesView
        {...actions.handlers}
        scrollToUnreadRequest={scrollToUnreadRequest}
        onSearchPress={onSearch ?? (() => setSearchOpen(true))}
        items={items}
        hasKeyword={false}
        isLoading={!snapshot}
        server={server}
        errorMessage={snapshot?.error}
        onConversationPressIn={(id) => {
          if (tabFocused === false || selectedId) return
          if (MOBILE_PERF_ENABLED && tab)
            recordConversationPressIn(
              { id: account.serverId, url: account.serverUrl, userId: account.userId },
              id,
            )
          if (needsVerification(client)) return
          recordMobilePerf("messages.prepare")
          warming.current?.abort()
          const controller = new AbortController()
          warming.current = controller
          void client.messages
            .list({ conversationId: id, limit: 40 }, { signal: controller.signal })
            .catch(() => {})
        }}
        onConversationPress={(id) => {
          const item = items.find((row) => row.conversation.id === id)
          if (item) onOpen(item.conversation)
        }}
        onRefresh={
          snapshot?.error
            ? () => {
                if (!pending) refresh((n) => n + 1)
              }
            : undefined
        }
        refreshing={pending && !!snapshot}
      />
      {tab && onRelogin && (
        <NetworkFailureDialog
          open={!!tabFocused && !pending && !restarting && !!snapshot?.networkFailure}
          onRetry={() => refresh((n) => n + 1)}
          onRelogin={() => {
            if (restarting) return
            setRestarting(true)
            void onRelogin().then((ok) => {
              if (!ok) {
                setRestarting(false)
                Alert.alert("无法重新登录", "请检查当前服务器和本机登录状态后重试。")
              }
            })
          }}
        />
      )}
      {actions.sheets}
      {searchOpen ? (
        <SDKMessageSearch session={session} onClose={() => setSearchOpen(false)} onOpen={onOpen} />
      ) : null}
      {contactsOpen ? (
        <SDKDirectory session={session} onClose={closeContacts} onConversation={onOpen} />
      ) : null}
    </>
  )
}
