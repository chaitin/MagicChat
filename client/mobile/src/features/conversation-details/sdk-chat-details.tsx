import MoreHorizontalIcon from "@hugeicons/core-free-icons/dist/esm/MoreHorizontalIcon"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Alert, FlatList, Modal, ScrollView, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useRouter } from "expo-router"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import {
  buildAddGroupMembersHref,
  buildCreateGroupConversationHref,
  buildConversationReportHref,
  buildGroupConversationEditHref,
} from "@/navigation/conversations"
import { exitGroup } from "@/features/contacts/directory/directory-actions"
import { ConversationDetailsFields, GroupExitAction, conversationDetailsTitle } from "@/features/conversation-details/conversation-details-view"
import { isBuiltinAssistantConversation } from "@/domain/conversations/conversation-order"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import type { ClientConversation } from "@/core/models"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import { TopicArchiveDialog } from "@/features/conversation/topic/topic-archive-dialog"
import { XGUIActionSheet, XGUIListItem, XGUIButton, useXGUITheme, useXGUIToast } from "@/xgui"
import type { SDKSession, TopicRow } from "@/adapters/sdk/contracts"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"
import { DirectControls } from "./direct-controls"
import { archiveTopic, readTopic } from "@/features/conversation/topic/topic-actions"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { watchProfile, canEditGroup, type SDKProfile } from "@/features/contacts/directory/directory-model"
import { ChatFiles } from "@/features/conversation/attachments/chat-files"
import { needsVerification } from "@/application/session/accounts"

type Props = {
  inline?: boolean
  session: SDKSession
  conversation: ClientConversation
  onClose: () => void
  onOpen: (card: ClientConversation, messageId?: string) => void
}

export function ChatDetails(props: Props) {
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  const view = <DetailsBody {...props} />
  if (props.inline) return view
  return (
    <Modal
      visible
      onRequestClose={() => {
        if (!overlay.current?.requestClose()) props.onClose()
      }}
    >
      <XGUIOverlayHost ref={overlay}>{view}</XGUIOverlayHost>
    </Modal>
  )
}

type DetailPage =
  | EntityReference
  | "create"
  | "invite"
  | "members"
  | "name"
  | "announcement"
  | "files"
  | "topics"
  | "group"

function DetailsBody({ session, conversation, onClose, onOpen, inline }: Props) {
  const router = useRouter()
  const toast = useXGUIToast()
  const { colors } = useXGUITheme()
  const insets = useSafeAreaInsets()
  const { client, account } = session
  const { id, type } = conversation
  const [page, setPage] = useState<DetailPage | null>(null)
  const [more, setMore] = useState(false)
  const [profile, setProfile] = useState<SDKProfile | null>(null)
  const [pending, setPending] = useState(false)
  const [archiveAllowed, setArchiveAllowed] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const locked = useRef(false)
  const live = useRef(false)
  const peer =
    type === "direct"
      ? conversation.members?.find((m) => m.type === "user" && m.id !== account.userId)
      : undefined
  const group = profile?.type === "group" && profile.id === id ? profile : undefined
  useEffect(() => {
    if (type !== "topic" || conversation.topic?.archived) return
    let watching = true
    void client.topics.get(id).then(
      (result) => {
        if (watching)
          setArchiveAllowed(
            result.conversation.id === id && result.canArchive && !result.conversation.topic.archived,
          )
      },
      () => {
        if (watching) setArchiveAllowed(false)
      },
    )
    return () => {
      watching = false
    }
  }, [id, type, client, conversation.topic?.archived])
  async function closeTopic() {
    if (locked.current || !live.current || needsVerification(client)) return
    locked.current = true
    setPending(true)
    try {
      if ((await archiveTopic(client.topics, conversation, () => live.current)) && live.current) onClose()
    } catch {
      if (live.current) Alert.alert("未能确认关闭结果", "请先返回核对话题状态，勿重复操作。")
    } finally {
      locked.current = false
      if (live.current) {
        setPending(false)
        setArchiving(false)
      }
    }
  }
  async function leave() {
    if (!group?.myRole || locked.current || !live.current || needsVerification(client)) return
    locked.current = true
    setLeaving(true)
    try {
      const result = await exitGroup(
        client,
        account.userId,
        {
          type: group.myRole === "owner" ? "dissolve" : "leave",
          groupId: id,
          name: group.displayName,
          myRole: group.myRole,
        },
        () => live.current,
      )
      if (result && live.current) router.dismissTo("/messages")
    } catch {
      if (live.current) Alert.alert("未能确认群聊状态", "请先核对群资料和权限，避免重复提交。")
    } finally {
      locked.current = false
      if (live.current) setLeaving(false)
    }
  }
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [client, id])
  useEffect(() => {
    if (type !== "group") return
    return watchProfile(client.contacts, { type: "group", id }, setProfile, () => setProfile(null))
  }, [client, id, type])
  async function change(command: "pin" | "mute", value: boolean) {
    if (!live.current || locked.current || needsVerification(client)) return
    if (command === "pin" && (isBuiltinAssistantConversation(conversation) || value === conversation.pinned))
      return
    if (command === "mute" && value === conversation.notificationMuted) return
    locked.current = true
    setPending(true)
    toast.show({
      type: "loading",
      duration: 0,
      message:
        command === "pin"
          ? value
            ? "正在置顶对话"
            : "正在取消置顶"
          : value
            ? "正在开启消息免打扰"
            : "正在关闭消息免打扰",
    })
    try {
      await client.conversations[command](id, value)
      toast.hide()
    } catch {
      toast.hide()
      if (live.current)
        toast.show({ type: "error", modal: false, message: "未能确认会话设置，请检查网络后核对。" })
    } finally {
      locked.current = false
      if (live.current) setPending(false)
    }
  }
  function closePage() {
    setPage(null)
  }
  function navigate(next: DetailPage) {
    if (inline) {
      if (typeof next === "object") return router.push(buildEntityDetailHref(next))
      if (next === "create" && peer) return router.push(buildCreateGroupConversationHref([peer.id]))
      if (next === "invite") return router.push(buildAddGroupMembersHref(id))
      if (next === "group") return router.push(buildEntityDetailHref({ id, type: "group" }))
      if (next === "announcement" || next === "name")
        return router.push(buildGroupConversationEditHref(id, next))
    }
    setPage(next)
  }
  function open(card: ClientConversation) {
    if (!live.current) return
    closePage()
    if (card.id === id) onClose()
    else onOpen(card)
  }
  const details = group
    ? {
        ...conversation,
        name: group.displayName,
        announcement: group.announcement,
        memberCount: group.memberCount || conversation.memberCount,
      }
    : conversation
  if (page === "files" && inline) {
    return (
      <ChatFiles
        session={session}
        conversation={conversation}
        onClose={closePage}
        onNavigate={open}
        onLocate={(messageId) => onOpen(conversation, messageId)}
      />
    )
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.background0 }}>
      <AppHeader
        title={conversationDetailsTitle(details)}
        onBackPress={onClose}
        actions={[{ icon: MoreHorizontalIcon, label: "更多聊天操作", onPress: () => setMore(true) }]}
      />
      <XGUIActionSheet
        open={more}
        onOpenChange={setMore}
        actions={[
          { label: "聊天文件", deferUntilClosed: true, onPress: () => setPage("files") },
          { label: "全部话题", deferUntilClosed: true, onPress: () => setPage("topics") },
          ...(type === "group"
            ? [{ label: "群组详情", deferUntilClosed: true, onPress: () => navigate("group") }]
            : []),
        ]}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <ConversationDetailsFields
          conversation={details}
          currentUserId={account.userId}
          server={sdkAvatarServer(account)}
          onMemberPress={(member) => navigate({ type: member.type, id: member.id })}
          onAddPress={group?.joined ? () => navigate("invite") : peer ? () => navigate("create") : undefined}
          onRemovePress={group && canEditGroup(group) ? () => setPage("members") : undefined}
          onGroupEdit={group && canEditGroup(group) ? navigate : undefined}
          preferenceMutationPending={pending || leaving || needsVerification(client)}
          setMuted={(value) => void change("mute", value)}
          setPinned={
            isBuiltinAssistantConversation(conversation) ? undefined : (value) => void change("pin", value)
          }
        />
        {peer ? (
          <DirectControls
            key={peer.id}
            session={session}
            conversationId={id}
            peer={peer}
            onReport={inline ? () => router.push(buildConversationReportHref(id)) : undefined}
          />
        ) : null}
        {archiveAllowed && conversation.topic && !conversation.topic.archived ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 24 }}>
            <XGUIButton
              accessibilityLabel="关闭话题"
              variant="danger"
              disabled={pending || needsVerification(client)}
              onPress={() => setArchiving(true)}
            >
              {pending && archiving ? "关闭中…" : "关闭话题"}
            </XGUIButton>
            <TopicArchiveDialog
              open={archiving}
              onOpenChange={setArchiving}
              saving={pending}
              onConfirm={() => void closeTopic()}
            />
          </View>
        ) : null}
        {inline && group?.joined && group.myRole && !needsVerification(client) ? (
          <GroupExitAction
            key={JSON.stringify([id, group.myRole, group.displayName])}
            isGroupOwner={group.myRole === "owner"}
            groupActionPending={leaving}
            runGroupAction={leave}
          />
        ) : null}
      </ScrollView>
      {page === "topics" ? (
        <TopicList session={session} conversation={conversation} onClose={closePage} onOpen={open} />
      ) : page === "files" ? (
        <ChatFiles session={session} conversation={conversation} onClose={closePage} onNavigate={open} />
      ) : page === "create" && peer ? (
        <SDKDirectory
          creating
          initialSelectedUserIds={[peer.id]}
          session={session}
          onClose={closePage}
          onConversation={open}
        />
      ) : page && typeof page === "object" ? (
        <SDKDirectory session={session} entity={page} onClose={closePage} onConversation={open} />
      ) : page && page !== "create" && type === "group" ? (
        <SDKDirectory
          session={session}
          groupId={id}
          startAt={page}
          onClose={closePage}
          onConversation={open}
        />
      ) : null}
    </View>
  )
}

function TopicList({ session: { client }, conversation, onClose, onOpen }: Props) {
  const { colors } = useXGUITheme()
  const { id, topic } = conversation
  const parentId = topic?.parentConversationId ?? id
  const [rows, setRows] = useState<TopicRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [next, setNext] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const live = useRef(false),
    pending = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [client, id])
  useEffect(() => {
    const cancel = new AbortController()
    void client.topics.list({ parentId, status: "all", cursor, limit: 30 }, { signal: cancel.signal }).then(
      (page) => {
        if (cancel.signal.aborted) return
        setRows((prev) => [
          ...new Map(
            [...prev, ...page.items.filter((item) => item.topic.parent_conversation_id === parentId)].map(
              (item) => [item.id, item],
            ),
          ).values(),
        ])
        setNext(page.nextCursor)
      },
      () => {
        if (!cancel.signal.aborted) setFailed(true)
      },
    )
    return () => cancel.abort()
  }, [client, cursor, parentId])
  async function select(row: TopicRow) {
    if (pending.current || !live.current) return
    pending.current = true
    setBusy(true)
    try {
      const card = await readTopic(client, parentId, row.topic.source_message_id, row.id)
      if (live.current) onOpen(card)
    } catch {
      if (live.current) Alert.alert("无法打开话题", "请检查网络及会话权限。")
    } finally {
      pending.current = false
      if (live.current) {
        setBusy(false)
      }
    }
  }
  function back() {
    if (!pending.current) onClose()
  }
  return (
    <Modal visible onRequestClose={back}>
      <View style={{ flex: 1, backgroundColor: colors.background0 }}>
        <AppHeader title="全部话题" onBackPress={back} />
        <FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          renderItem={({ item, index }) => (
            <XGUIListItem
              title={item.name || "话题"}
              disabled={busy}
              separator={index > 0}
              description={item.topic.archived ? "已关闭" : item.topic.participating ? "已参与" : "未参与"}
              onPress={() => void select(item)}
            />
          )}
          ListEmptyComponent={
            <ContentState
              loading={!failed && next === undefined}
              message={failed ? "加载失败，请返回重试。" : next === undefined ? "正在加载话题" : "暂无话题"}
            />
          }
          ListFooterComponent={
            failed && rows.length > 0 ? (
              <ContentState message="加载失败，请返回重试。" />
            ) : next ? (
              <XGUIButton
                variant="secondary"
                onPress={() => {
                  setCursor(next)
                  setNext(undefined)
                }}
              >
                更多话题
              </XGUIButton>
            ) : null
          }
        />
      </View>
    </Modal>
  )
}
