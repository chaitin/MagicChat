import { useMemo, useRef, useState } from "react"
import { Keyboard, Modal } from "react-native"
import { Text } from "@/components/mi-sans-text"
import type { ClientConversation, ClientForwardBundleMessageBody } from "@/core/models"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import { useReadOnlyActions } from "@/features/conversation/messages/use-read-only-actions"
import { StickerViewport } from "@/features/conversation/stickers/sticker-message"
import {
  collectMessageResources,
  type MessageMentionLabelResolver,
  type PresentedMessage,
} from "@/domain/messages/message-presenter"
import { presentChatRecordMessages } from "@/features/chat-records/chat-record-model"
import { ChatRecordView } from "@/features/chat-records/chat-record-view"
import { useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { AttachmentPreview } from "@/features/conversation/attachments/attachment-preview"
import { useAttachmentResources } from "@/features/conversation/attachments/use-attachments"
import { LivePage } from "@/navigation/session-page"

// 只保留源消息 ID。撤回、失权和页面关闭后不再持有可打开的独立记录快照。
export function useSDKRecord(
  session: SDKSession,
  presentation: { messages: PresentedMessage[]; resolveMentionLabel: MessageMentionLabelResolver },
  onNavigate: (card: ClientConversation) => void,
  routed = false,
) {
  const [id, setId] = useState("")
  const body = id ? presentation.messages.find((row) => row.id === id)?.body : undefined
  const open = body?.type === "forward_bundle"
  return {
    open,
    onOpen: (next: string) => {
      Keyboard.dismiss()
      setId(next)
    },
    viewer: open ? (
      <SDKRecord
        routed={routed}
        session={session}
        body={body}
        recordId={id}
        resolveMentionLabel={presentation.resolveMentionLabel}
        onBack={() => setId("")}
        onNavigate={(card) => {
          setId("")
          onNavigate(card)
        }}
      />
    ) : null,
  }
}

function SDKRecord({
  routed,
  session,
  body,
  recordId,
  resolveMentionLabel,
  onBack,
  onNavigate,
}: {
  routed: boolean
  onNavigate: (card: ClientConversation) => void
  session: SDKSession
  body: ClientForwardBundleMessageBody
  recordId: string
  resolveMentionLabel: MessageMentionLabelResolver
  onBack: () => void
}) {
  const { colors } = useXGUITheme()
  const [server] = useState(() => sdkAvatarServer(session.account))
  const [nestedId, setNestedId] = useState("")
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const items = useMemo(() => presentChatRecordMessages(body, recordId), [body, recordId])
  const actions = useReadOnlyActions(
    session,
    items.map((item) => item.message),
    resolveMentionLabel,
    onNavigate,
    routed,
  )
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  const nested = nestedId ? items.find((row) => row.message.id === nestedId)?.message.body : undefined
  const refs = useMemo(
    () => new Map(collectMessageResources(items.map((item) => item.message)).map((ref) => [ref.fileId, ref])),
    [items],
  )
  const media = useAttachmentResources(session.client, refs)
  const view = (
    <XGUIOverlayHost ref={overlay}>
      <StickerViewport client={session.client} active={!nested && !media.preview} visible={visible}>
        <ChatRecordView
          readOnlyCopy
          items={items}
          onVisible={setVisible}
          goBack={onBack}
          currentUserId={session.account.userId}
          server={server}
          resolveMentionLabel={resolveMentionLabel}
          resourceStates={media.states}
          onOpenRecord={setNestedId}
          onImagePress={media.open}
          onVideoPress={(video) => void media.open(video.fileId)}
          onMentionPress={actions.openEntity}
          onMessageLongPress={actions.onLongPress}
          onResourceError={media.invalidate}
          onResourcePress={media.open}
          onVoiceResourcePress={media.open}
        >
          {actions.dialogs}
          {media.error ? <Text style={{ color: colors.destructive, padding: 12 }}>{media.error}</Text> : null}
          {media.preview ? (
            <AttachmentPreview routed={routed} key={media.preview.fileId} media={media} />
          ) : null}
          {nested?.type === "forward_bundle" ? (
            <SDKRecord
              routed={routed}
              session={session}
              body={nested}
              recordId={nestedId}
              resolveMentionLabel={resolveMentionLabel}
              onBack={() => setNestedId("")}
              onNavigate={onNavigate}
            />
          ) : null}
        </ChatRecordView>
      </StickerViewport>
    </XGUIOverlayHost>
  )
  if (routed)
    return (
      <LivePage kind="chat-records" onDismiss={onBack}>
        {view}
      </LivePage>
    )
  return (
    <Modal
      visible
      onRequestClose={() => {
        if (!overlay.current?.requestClose()) onBack()
      }}
    >
      {view}
    </Modal>
  )
}
