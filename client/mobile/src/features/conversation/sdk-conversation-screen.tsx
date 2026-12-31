import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react"
import { Keyboard, View } from "react-native"
import { useRouter } from "expo-router"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import { ConversationTimeline } from "./history/conversation-timeline"
import { MOBILE_PERF_ENABLED, recordConversationReady, recordMobilePerf } from "@/diagnostics/mobile-perf"
import { Text } from "@/components/mi-sans-text"
import { useChatWindow } from "./history/use-chat-window"
import type { ClientConversation } from "@/core/models"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { conversationPermissions, type ConversationGrant } from "@/domain/messages/conversation-permissions"
import { useSDKMentions } from "@/features/conversation/composer/use-mentions"
import { useChatStatus } from "./use-chat-status"
import { ConversationView } from "@/features/conversation/conversation-view"
import { type ComposerEntryMode } from "@/features/conversation/composer/message-composer"
import { AttachmentPreview } from "@/features/conversation/attachments/attachment-preview"
import { useSDKAttachments } from "@/features/conversation/attachments/use-attachments"
import { useChatReceipts } from "./history/use-chat-receipts"
import { useXGUITheme, useXGUIToast } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { useVisibleHistory } from "@/features/conversation/history/use-history"
import { StickerViewport } from "./stickers/sticker-message"
import { usePendingRetry } from "./messages/use-pending-retry"
import { needsVerification } from "@/application/session/accounts"
import { useAccountControls } from "@/providers/sdk-workspace"
import { DeliveryNotice } from "@/features/messages/delivery-notice"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"
import { useMessageActions } from "@/features/conversation/messages/use-sdk-message-actions"
import { SDKSendPicker } from "@/features/send-to/sdk-send-picker"
import { ChatFiles } from "@/features/conversation/attachments/chat-files"
import { ChatDetails } from "@/features/conversation-details/sdk-chat-details"
import { ReactionUsers } from "@/features/conversation/messages/reaction-users"
import { useSDKRecord } from "@/features/chat-records/use-sdk-record"
import { useTopicAccess, TopicParticipation } from "./topic/use-topic-access"
import { SDKComposer, OfflineDraft } from "@/features/conversation/composer/sdk-composer"
import { ConversationConsent } from "@/features/conversation/composer/conversation-consent"

export function SDKConversation({
  loading,
  routeActive = true,
  initialMessageId = "",
  session,
  conversation,
  onDetails,
  onBack,
  onOpen,
  backRef,
}: {
  session: SDKSession
  conversation: ClientConversation
  loading: React.ReactElement
  onDetails?: () => void
  routeActive?: boolean
  initialMessageId?: string
  onBack: () => void
  onOpen: (conversation: ClientConversation) => void
  backRef: Ref<() => void>
}) {
  const { colors } = useXGUITheme()
  const mentions = useSDKMentions(session.client, conversation)
  const router = useRouter()
  const [initialMode, setInitialMode] = useState<ComposerEntryMode>()
  const { history, position } = useChatWindow(
    session,
    mentions.conversation,
    initialMessageId,
    routeActive,
    () => setInitialMode(undefined),
  )
  const { anchor, showLatest } = position
  useEffect(() => {
    if (MOBILE_PERF_ENABLED && routeActive && !anchor) recordMobilePerf("conversation.commit")
  })
  useEffect(() => {
    if (!MOBILE_PERF_ENABLED || !routeActive || anchor || history.isLoading || history.error) return
    const { serverId: id, serverUrl: url, userId } = session.account
    recordConversationReady({ id, url, userId }, conversation.id, history.confirmed.length)
  }, [
    routeActive,
    anchor,
    history.isLoading,
    history.error,
    history.confirmed.length,
    session.account,
    conversation.id,
  ])
  const record = useSDKRecord(session, history, onOpen, !!onDetails)
  const [server] = useState(() => sdkAvatarServer(session.account))
  const product = useAccountControls()?.product === true
  const [grant, setGrant] = useState<ConversationGrant>(product ? "full" : "none")
  const [groupOpen, setGroupOpen] = useState(false)
  const [entity, setEntity] = useState<EntityReference | null>(null)
  const closeEntity = useCallback(() => setEntity(null), [])
  function openEntity(target: EntityReference) {
    Keyboard.dismiss()
    if (onDetails) return router.push(buildEntityDetailHref(target))
    setEntity(target)
  }
  const [filesOpen, setFilesOpen] = useState(false)
  const [reaction, setReaction] = useState<{ id: string; text: string } | null>(null)
  const showingReaction =
    reaction &&
    history.confirmed.some(
      (m) =>
        m.id === reaction.id &&
        m.body.type !== "revoked" &&
        m.reactions.some((r) => r.text === reaction.text),
    )
      ? reaction
      : null
  const closeGroup = useCallback(() => setGroupOpen(false), [])
  const { visible, update: setVisible } = useVisibleHistory(history.confirmed, history.messages)
  const media = useSDKAttachments(session.client, history.confirmed, visible, routeActive)
  const toast = useXGUIToast()
  const live = useRef(false)
  if (!routeActive && initialMode) setInitialMode(undefined)
  useLayoutEffect(() => {
    live.current = routeActive
    return () => {
      live.current = false
    }
  }, [session.client, conversation.id, routeActive])
  const localOnly = needsVerification(session.client)
  const permissions = conversationPermissions(
    conversation,
    grant,
    !localOnly && !history.isLoading && !history.error,
  )
  const topics = useTopicAccess(session.client, conversation, history.confirmed, live, onOpen)
  const inChat =
    routeActive && !groupOpen && !entity && !media.preview && !filesOpen && !record.open && !showingReaction
  const actions = useMessageActions(
    session.client,
    conversation.id,
    history,
    permissions,
    inChat,
    topics.create,
  )
  const back = actions.selection ? actions.cancelSelection : onBack
  useImperativeHandle(backRef, () => back, [back])
  const focused = inChat && !actions.forward && !actions.selection
  const status = useChatStatus(session.client, conversation, focused, permissions.send && routeActive)
  useEffect(() => {
    if (live.current && actions.error) toast.show({ type: "error", modal: false, message: actions.error })
  }, [toast, actions.error])
  useEffect(() => {
    if (live.current && media.error) toast.show({ type: "error", modal: false, message: media.error })
  }, [toast, media.error])
  const unreadOutsideCount = useChatReceipts(
    session.client.conversations,
    conversation,
    history.confirmed,
    visible,
    permissions.read && focused && !anchor,
  )
  const retry = usePendingRetry(session.client.messages, history.outbox, permissions.retry && inChat, live)
  return (
    <ConversationView
      conversation={conversation}
      selection={actions.selection ? { count: actions.selection.selected.size, onForward: actions.forwardSelected } : undefined}
      statusTitle={status.typing && status.label ? "对方正在输入…" : undefined}
      unreadOutsideCount={unreadOutsideCount}
      onBack={back}
      onFiles={
        actions.selection || onDetails || conversation.type !== "topic"
          ? undefined
          : () => {
              Keyboard.dismiss()
              setFilesOpen(true)
            }
      }
      onDetails={
        !actions.selection
          ? () => {
              if (onDetails) onDetails()
              else setGroupOpen(true)
            }
          : undefined
      }
    >
      {record.viewer}
      <DeliveryNotice />
      {showingReaction ? (
        <ReactionUsers
          api={session.client.messages}
          account={session.account}
          conversationId={conversation.id}
          {...showingReaction}
          onClose={() => setReaction(null)}
          onOpen={(target) => {
            setReaction(null)
            openEntity(target)
          }}
        />
      ) : null}
      {entity ? (
        <SDKDirectory session={session} entity={entity} onClose={closeEntity} onConversation={onOpen} />
      ) : null}
      {filesOpen ? (
        <ChatFiles
          session={session}
          conversation={conversation}
          onNavigate={onOpen}
          onClose={() => setFilesOpen(false)}
        />
      ) : null}
      {groupOpen ? (
        <ChatDetails
          session={session}
          conversation={mentions.conversation}
          onClose={closeGroup}
          onOpen={(next) => {
            closeGroup()
            onOpen(next)
          }}
        />
      ) : null}
      <StickerViewport client={session.client} active={inChat && !actions.forward} visible={visible}>
        <ConversationTimeline
          loading={loading}
          page={history}
          position={position}
          display={{
            server,
            currentUserId: session.account.userId,
            conversationId: conversation.id,
            selection: actions.selection,
            active: routeActive,
          }}
          media={media}
          events={{
            onVisible: setVisible,
            onRecord: record.onOpen,
            onReaction: (id, text) => setReaction({ id, text }),
            onLongPress: actions.onLongPress,
            dismissAccessory: actions.dismissAccessory,
            isComposerFocused: focused && permissions.send ? actions.isComposerFocused : undefined,
            openEntity,
            openTopic: topics.openTopic,
          }}
          editing={
            inChat && (permissions.forward || permissions.send || permissions.removeReaction)
              ? {
                  canCreateTopic: permissions.createTopic,
                  canAddReaction: permissions.addReaction,
                  nativeSelection: permissions.reply,
                  react: permissions.addReaction || permissions.removeReaction ? actions.react : undefined,
                  vote: permissions.vote ? actions.vote : undefined,
                  retry: permissions.retry ? retry : undefined,
                  mention:
                    permissions.send && mentions.groupId
                      ? (target) => {
                          const member = mentions.candidates.find(
                            (c) => c.targetType === target.type && c.id === target.id,
                          )
                          if (member) actions.insertMention(member)
                        }
                      : undefined,
                }
              : undefined
          }
        />
      </StickerViewport>
      {media.preview ? <AttachmentPreview media={media} history={history} routed={!!onDetails} /> : null}
      {actions.forward ? (
        <SDKSendPicker
          routed={!!onDetails}
          session={session}
          request={{
            purpose: "forward",
            sourceConversationId: conversation.id,
            ...actions.forward,
          }}
          onClose={actions.closeForward}
        />
      ) : null}
      {actions.sheets}
      {localOnly ? (
        <OfflineDraft client={session.client} conversationId={conversation.id} />
      ) : permissions.topicReadOnly ? (
        <TopicParticipation
          conversation={conversation}
          active={routeActive}
          disabled={topics.busy || history.isLoading || !!history.error}
          onJoin={topics.join}
        />
      ) : !actions.selection && (grant === "none" || (grant === "limited" && conversation.canSend)) ? (
        <ConversationConsent
          canSend={!!conversation.canSend}
          disabled={history.isLoading || !!history.error}
          inChat={inChat}
          live={live}
          onEnable={(mode) => {
            setInitialMode(mode)
            setGrant(mode ? "full" : "limited")
          }}
        />
      ) : permissions.send ? (
        <>
          <View style={{ display: actions.selection ? "none" : "flex" }}>
            <SDKComposer
              active={focused}
              onAccepted={showLatest}
              initialMode={initialMode}
              speech={session.client.speech}
              onTypingChange={status.onTypingChange}
              candidates={mentions.candidates}
              client={session.client}
              server={server}
              conversationId={conversation.id}
              actions={actions}
            />
          </View>
        </>
      ) : actions.selection || (history.isLoading && !history.error) ? null : (
        <Text style={{ color: colors.textSecondary, textAlign: "center", padding: 12 }}>
          {permissions.read ? "当前会话无法发言" : "当前会话暂不可用"}
        </Text>
      )}
    </ConversationView>
  )
}
