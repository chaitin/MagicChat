import { useEffect, useMemo, useRef, useState } from "react"
import { BackHandler, FlatList, Modal, View } from "react-native"
import { useIsFocused } from "expo-router"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import { Text } from "@/components/mi-sans-text"
import type { ClientConversation } from "@/core/models"
import type { AttachmentResourceReference } from "@/core/resource-models"
import { collectMessageResources, formatFileSize } from "@/domain/messages/message-presenter"
import { VoiceMessagePlayer } from "@/features/conversation/voice/voice-message-player"
import { XGUIButton, XGUIListItem, useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { observeFiles, mediaTypes, type MediaKind, type FileSnapshot } from "./file-records"
import { AttachmentPreview } from "./attachment-preview"
import { LocatedMessages } from "@/features/conversation/history/located-messages"
import { useAttachmentResources } from "./use-attachments"

type Props = {
  onLocate?: (messageId: string) => void
  session: SDKSession
  onNavigate: (card: ClientConversation) => void
  conversation: ClientConversation
  onClose: () => void
}
export function ChatFiles(props: Props) {
  const [kind, setKind] = useState<MediaKind>("file")
  return <MediaPage key={kind} {...props} kind={kind} onChange={setKind} />
}
function MediaPage({
  onLocate,
  session,
  onNavigate,
  conversation,
  onClose,
  kind,
  onChange,
}: Props & { kind: MediaKind; onChange: (value: MediaKind) => void }) {
  const { colors } = useXGUITheme()
  const insets = useSafeAreaInsets()
  const [view, setView] = useState<FileSnapshot>({ items: [], loading: true, failed: false, more: true })
  const [focus, setFocus] = useState("")
  const focused = useIsFocused()
  useEffect(() => {
    if (!onLocate || !focused) return
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose()
      return true
    })
    return () => listener.remove()
  }, [onLocate, focused, onClose])
  const locate = onLocate ?? setFocus
  const reader = useRef<ReturnType<typeof observeFiles> | null>(null)
  useEffect(() => {
    const sub = observeFiles(session.client, conversation.id, setView, kind)
    reader.current = sub
    return () => {
      reader.current = null
      sub.close()
    }
  }, [session.client, conversation.id, kind])
  const refs = useMemo(
    () =>
      new Map<string, AttachmentResourceReference>(
        view.items.map((row) => [
          row.file_id,
          row.message
            ? collectMessageResources([row.message])[0]!
            : {
                kind: "file",
                type: "attachment",
                fileId: row.file_id,
                fileName: row.name,
                expectedSizeBytes: row.size_bytes,
              },
        ]),
      ),
    [view.items],
  )
  const images = useMemo(
    () => (kind === "image" ? view.items.flatMap((item) => (item.message ? [item.message] : [])) : undefined),
    [kind, view.items],
  )
  const media = useAttachmentResources(session.client, refs, images)
  const opening =
    kind === "file" &&
    Array.from(media.states.values()).some((s) => s.status === "loading" || s.status === "ready")
  const content = (
    <View style={{ flex: 1, backgroundColor: colors.background0, paddingBottom: insets.bottom }}>
      <AppHeader title="聊天文件" onBackPress={onClose} />
      <View style={{ flexDirection: "row", gap: 6, paddingHorizontal: 12 }}>
        {(Object.keys(mediaTypes) as MediaKind[]).map((value) => (
          <XGUIButton
            key={value}
            size="mini"
            style={{ flex: 1 }}
            variant={kind === value ? "primary" : "secondary"}
            onPress={() => onChange(value)}
          >
            {mediaTypes[value]}
          </XGUIButton>
        ))}
      </View>
      <Text style={{ color: colors.textSecondary, padding: 12, fontSize: 13 }}>
        {kind === "file"
          ? "云端文件 · 点击文件名定位原消息，点击「打开」下载查看。"
          : "仅显示已同步到本机的" + mediaTypes[kind] + "，点击标题定位原消息。"}
      </Text>
      {media.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, padding: 12 }}>
          {media.error}
        </Text>
      ) : null}
      <FlatList
        data={view.items}
        keyExtractor={(item) => item.message_id}
        ListEmptyComponent={
          view.failed ? null : (
            <ContentState
              loading={view.loading}
              message={view.loading ? "正在加载" : "暂无" + mediaTypes[kind] + "记录"}
            />
          )
        }
        renderItem={({ item, index }) => (
          <View>
            <XGUIListItem
              separator={index > 0}
              title={item.name || "文件"}
              description={
                (item.size_bytes ? formatFileSize(item.size_bytes) + " · " : "") +
                item.created_at.slice(0, 10)
              }
              onPress={() => {
                if (!opening) locate(item.message_id)
              }}
              trailing={
                kind === "voice" ? undefined : (
                  <XGUIButton
                    size="mini"
                    variant="secondary"
                    disabled={opening}
                    loading={media.states.get(item.file_id)?.status === "loading"}
                    onPress={() => void media.open(item.file_id, item.message_id)}
                  >
                    打开
                  </XGUIButton>
                )
              }
            />
            {item.message?.body.type === "voice" ? (
              <View
                style={{ paddingHorizontal: 14, paddingVertical: 8, backgroundColor: colors.background2 }}
              >
                <VoiceMessagePlayer
                  fileId={item.file_id}
                  durationMS={item.message.body.durationMS}
                  transcript={item.message.body.transcript}
                  onLongPress={() => locate(item.message_id)}
                  state={media.states.get(item.file_id)}
                  onResourceError={media.invalidate}
                  onResourceRequest={media.open}
                />
              </View>
            ) : null}
          </View>
        )}
        ListFooterComponent={
          view.more && (!view.loading || view.items.length) ? (
            <XGUIButton
              variant="secondary"
              disabled={view.loading}
              onPress={() => void reader.current?.more()}
            >
              {view.failed ? "加载失败，点击重试" : view.loading ? "正在加载" : "更多" + mediaTypes[kind]}
            </XGUIButton>
          ) : null
        }
      />
      {media.preview ? (
        <AttachmentPreview
          media={media}
          routed={!!onLocate}
          history={
            images
              ? {
                  hasOlder: view.more && !view.loading,
                  olderCursor: images.at(-1)?.seq,
                  fetchOlder: async () =>
                    (await reader.current?.more()) ?? { isError: true, messages: [], more: false },
                }
              : undefined
          }
        />
      ) : null}
      {focus && view.items.some((r) => r.message_id === focus) ? (
        <LocatedMessages
          session={session}
          conversation={conversation}
          messageId={focus}
          onNavigate={(card) => {
            onClose()
            onNavigate(card)
          }}
          onClose={() => setFocus("")}
        />
      ) : null}
    </View>
  )
  return onLocate ? (
    content
  ) : (
    <Modal visible onRequestClose={onClose}>
      {content}
    </Modal>
  )
}
