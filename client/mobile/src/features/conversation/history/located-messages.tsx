import { useEffect, useRef, useState } from "react"
import { Keyboard, Modal, View } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { Text } from "@/components/mi-sans-text"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import { ContentState } from "@/components/feedback/content-state"
import type { ClientConversation } from "@/core/models"
import { ConversationView } from "@/features/conversation/conversation-view"
import { MessageList } from "@/features/conversation/messages/message-list"
import { XGUIButton, useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { observeLocated, type LocatedWindow } from "./message-search"
import { useHistoryPresentation } from "./use-history"
import { useSDKRecord } from "@/features/chat-records/use-sdk-record"

import { AttachmentPreview } from "@/features/conversation/attachments/attachment-preview"
import { useSDKAttachments } from "@/features/conversation/attachments/use-attachments"
import { useReadOnlyActions } from "@/features/conversation/messages/use-read-only-actions"
import { StickerViewport } from "../stickers/sticker-message"
import { readTopic } from "@/features/conversation/topic/topic-actions"

type Props = {
  session: SDKSession
  conversation: ClientConversation
  messageId: string
  onClose: () => void
  onOpen?: () => void
  onNavigate: (card: ClientConversation) => void
}

// 定位窗口不合并到实时页，不挂载发送与已读同步；关闭后保留原滚动位置。
export function LocatedMessages(props: Props) {
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  const [trail, setTrail] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  const messageId = trail.at(-1) ?? props.messageId
  const back = () => (trail.length ? setTrail((ids) => ids.slice(0, -1)) : props.onClose())
  return (
    <Modal
      visible
      onRequestClose={() => {
        if (!overlay.current?.requestClose()) back()
      }}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <XGUIOverlayHost ref={overlay}>
          <ConversationView conversation={props.conversation} onBack={back}>
            <WindowReader
              {...props}
              key={JSON.stringify([props.conversation.id, messageId, retry])}
              messageId={messageId}
              retry={() => setRetry((n) => n + 1)}
              onLocate={(id) => {
                if (id !== messageId) setTrail((ids) => [...ids, id])
              }}
            />
          </ConversationView>
        </XGUIOverlayHost>
      </GestureHandlerRootView>
    </Modal>
  )
}

type WindowProps = Props & { retry: () => void; onLocate: (id: string) => void }
function WindowReader(props: WindowProps) {
  const {
    session: { client },
    conversation,
    messageId,
  } = props
  const [window, setWindow] = useState<LocatedWindow | null>()
  const reader = useRef<ReturnType<typeof observeLocated> | null>(null)
  useEffect(() => {
    const current = observeLocated(
      client,
      conversation.id,
      conversation.topic?.parentConversationId,
      messageId,
      setWindow,
    )
    reader.current = current
    return () => {
      reader.current = null
      current.close()
    }
  }, [client, conversation.id, conversation.topic?.parentConversationId, messageId])
  if (!window)
    return (
      <ContentState
        loading={window === undefined}
        message={window === undefined ? "正在定位消息" : "无法定位，请检查网络或确认原消息仍可见。"}
      >
        {window === null ? <XGUIButton onPress={props.retry}>重新定位</XGUIButton> : null}
      </ContentState>
    )
  return (
    <WindowContent {...props} window={window} more={(direction) => void reader.current?.more(direction)} />
  )
}

function WindowContent({
  session,
  conversation,
  messageId,
  window,
  onNavigate,
  onOpen,
  onClose,
  onLocate,
  retry,
  more,
}: WindowProps & { window: LocatedWindow; more: (direction: "older" | "newer") => void }) {
  const { client, account } = session
  const [server] = useState(() => sdkAvatarServer(account))
  const { colors } = useXGUITheme()
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const presentation = useHistoryPresentation(session, conversation, {
    messages: window.messages,
    outbox: [],
  })
  const media = useSDKAttachments(client, window.messages, visible)
  const actions = useReadOnlyActions(
    session,
    presentation.messages,
    presentation.resolveMentionLabel,
    onNavigate,
  )
  const record = useSDKRecord(session, presentation, onNavigate)
  const live = useRef(false),
    opening = useRef(false)
  const [topicError, setTopicError] = useState(false)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  async function openTopic(id: string) {
    const source = window.messages.find((m) => m.topic?.conversationId === id && m.body.type !== "revoked")
    if (!source || opening.current || conversation.type === "topic") return
    opening.current = true
    setTopicError(false)
    try {
      const next = await readTopic(client, conversation.id, source.id, id)
      if (live.current) onNavigate(next)
    } catch {
      if (live.current) setTopicError(true)
    } finally {
      opening.current = false
    }
  }
  return (
    <>
      {record.viewer}
      {actions.dialogs}
      {media.preview ? <AttachmentPreview media={media} /> : null}
      {topicError || media.error ? (
        <Text style={{ padding: 10, color: colors.destructive }}>
          {topicError ? "话题暂不可用，请检查权限。" : media.error}
        </Text>
      ) : null}
      <StickerViewport client={client} active={!record.open && !media.preview} visible={visible}>
        <MessageList
          {...presentation}
          readOnly
          allowHistoryNavigation
          allowMedia
          onVisibleMessageIdsChange={setVisible}
          onImageWindowChange={media.onImageWindowChange}
          pagingWindow={{
            more: window.newer,
            loading: !!window.loading,
            failed: window.failed === "newer",
            onNewer: () => more("newer"),
          }}
          onOpenRecord={record.onOpen}
          initialMessageId={messageId}
          server={server}
          conversationId={conversation.id}
          currentUserId={account.userId}
          optimisticMessages={[]}
          canAddReaction={false}
          canCreateTopic={false}
          canRespondToChoice={false}
          error={null}
          hasOlder={window.older}
          olderCursor={window.messages.at(-1)?.seq}
          olderError={window.failed === "older" ? Error("加载更早消息失败") : null}
          isFetchingOlder={window.loading === "older"}
          isLoading={false}
          resourceStates={media.states}
          onLoadOlder={() => more("older")}
          onRetry={retry}
          onMessageLongPress={actions.onLongPress}
          onAvatarPress={actions.openEntity}
          onImagePress={media.open}
          onVideoPress={(video) => void media.open(video.fileId)}
          onMentionPress={actions.openEntity}
          onOpenTopic={openTopic}
          onLocateReplyMessage={(m) => {
            if (m.replyTo) onLocate(m.replyTo.id)
          }}
          onResourceError={media.invalidate}
          onResourcePress={media.open}
          onVoiceResourcePress={media.open}
          onContentTouch={Keyboard.dismiss}
        />
      </StickerViewport>
      <View style={{ padding: 8 }}>
        <XGUIButton variant="secondary" onPress={onOpen ?? onClose}>
          {(window.gap ? "上下文不完整 · " : "") + (onOpen ? "进入会话" : "返回当前消息")}
        </XGUIButton>
      </View>
    </>
  )
}
