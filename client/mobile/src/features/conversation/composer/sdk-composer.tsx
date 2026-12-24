import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { AppState, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import type { MentionCandidate } from "@/features/conversation/composer/mention-model"
import { MessageComposer, type ComposerEntryMode } from "@/features/conversation/composer/message-composer"
import {
  enqueueAttachment,
  type AttachmentSender,
  type SelectedAttachment,
} from "@/features/conversation/attachments/attachment-send"
import { useXGUITheme } from "@/xgui"
import type { SDKSession, SDKClient } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { createTextSession, type TextClient, type TextState } from "./text-session"
import { needsVerification } from "@/application/session/accounts"
import { ReviewSend } from "@/features/messages/delivery-notice"
import { useMessageActions } from "@/features/conversation/messages/use-sdk-message-actions"

export function OfflineDraft({
  client,
  conversationId,
}: {
  client: { drafts: Pick<SDKClient["drafts"], "get"> }
  conversationId: string
}) {
  const { colors } = useXGUITheme()
  const [text, setText] = useState("")
  useEffect(() => {
    let live = true
    void client.drafts.get(conversationId).then(
      (draft) => {
        if (live && typeof draft?.text === "string" && draft.text) setText("本地草稿：" + draft.text)
      },
      () => {
        if (live) setText("暂时无法读取本地草稿。")
      },
    )
    return () => {
      live = false
    }
  }, [client, conversationId])
  return (
    <View style={{ padding: 12, gap: 6 }}>
      {text ? (
        <Text numberOfLines={4} style={{ color: colors.textPrimary }}>
          {text}
        </Text>
      ) : null}
      <Text style={{ color: colors.textSecondary }}>当前仅查看本地消息，网络恢复后自动复核身份。</Text>
    </View>
  )
}

export function SDKComposer({
  rememberPreview,
  onAccepted,
  active,
  initialMode,
  createSpeechSocket,
  onTypingChange,
  candidates,
  client,
  server,
  conversationId,
  actions: { attachComposer, replyTarget, clearReply },
}: {
  client: TextClient &
    Pick<SDKClient, "subscribe"> & { messages: AttachmentSender & Pick<SDKClient["messages"], "pending"> }
  server: ReturnType<typeof sdkAvatarServer>
  conversationId: string
  actions: Pick<ReturnType<typeof useMessageActions>, "attachComposer" | "replyTarget" | "clearReply">
  rememberPreview: (localId: number, uri: string) => Promise<void>
  active: boolean
  onAccepted: () => void
  initialMode?: ComposerEntryMode
  createSpeechSocket?: SDKSession["createSpeechSocket"]
  candidates: MentionCandidate[]
  onTypingChange: (typing: boolean) => void
}) {
  const { colors } = useXGUITheme()
  const [state, setState] = useState<TextState>({ value: "", phase: "loading" })
  // 输入栏只在挂载时读取 initialContent。别页改过草稿才重建，隐藏期间不随每次击键重挂录音器。
  const [externalVersion, setExternalVersion] = useState(0)
  const [inputVersion, setInputVersion] = useState(0)
  if (active && inputVersion !== externalVersion) setInputVersion(externalVersion)
  const editor = useRef<ReturnType<typeof createTextSession> | null>(null)
  const interactive = useRef(active)
  useLayoutEffect(() => {
    interactive.current = active
    return () => {
      interactive.current = false
    }
  }, [active])
  useEffect(() => {
    const current = createTextSession(client, conversationId, (next, replaced) => {
      setState(next)
      if (replaced) setExternalVersion((version) => version + 1)
    })
    editor.current = current
    const sub = AppState.addEventListener("change", (status) => {
      if (status !== "active") void current.flush()
    })
    return () => {
      sub.remove()
      editor.current = null
      void current.close()
    }
  }, [client, conversationId])

  useEffect(() => {
    if (!active) void editor.current?.flush()
  }, [active])

  async function sendAttachment(selection: SelectedAttachment | string) {
    const current = editor.current
    if (!current || !interactive.current || needsVerification(client)) return false
    const replyId = replyTarget?.id
    const accepted = await current.sendOther(
      typeof selection === "string" ? "transcript" : "media",
      async () => {
        if (typeof selection === "string") {
          // 发送录音转写不能覆盖用户原先输入的文本草稿。
          await client.messages.send({
            conversationId,
            body: { type: "text", content: selection },
            ...(replyId ? { replyToMessageId: replyId } : {}),
          })
        } else
          await enqueueAttachment(client.messages, conversationId, selection, replyId, (localId) =>
            rememberPreview(localId, selection.upload.uri),
          )
      },
    )
    if (accepted && editor.current === current) {
      if (replyId) clearReply(replyId)
      onAccepted()
    }
    return accepted ?? false
  }

  return (
    <View style={{ backgroundColor: colors.background1 }}>
      {state.warning ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, padding: 8 }}>
          {state.warning}
        </Text>
      ) : null}
      {state.phase === "review" ? (
        <ReviewSend
          client={client}
          conversationId={conversationId}
          state={state}
          resolve={(restore) => {
            if (interactive.current) void editor.current?.resolveReview(restore, state)
          }}
        />
      ) : null}
      {state.phase === "ready" || state.phase === "sending" ? (
        <MessageComposer
          key={inputVersion}
          suspended={!active}
          initialMode={initialMode}
          onTypingChange={onTypingChange}
          ref={attachComposer}
          server={server}
          transcriptionEnabled={false}
          createSpeechSocket={createSpeechSocket}
          onSendTranscript={sendAttachment}
          initialContent={state.value}
          initialMentions={state.mentions}
          onDraftChange={(value, mentions) => {
            if (interactive.current) editor.current?.edit(value, mentions)
          }}
          disabled={state.phase !== "ready"}
          sending={state.phase === "sending"}
          mentionCandidates={candidates}
          replyTarget={replyTarget}
          onClearReply={() => clearReply()}
          onSend={async (content) => {
            const current = editor.current
            if (!current || !interactive.current || needsVerification(client)) return false
            const replyId = replyTarget?.id
            const accepted = await current.send(replyId, content)
            if (accepted && editor.current === current) {
              if (replyId) clearReply(replyId)
              onAccepted()
            }
            return accepted ?? false
          }}
          onSendUpload={sendAttachment}
          onSendVoice={sendAttachment}
        />
      ) : null}
    </View>
  )
}
