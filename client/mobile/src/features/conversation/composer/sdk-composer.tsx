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
import { useXGUITheme, useXGUIToast } from "@/xgui"
import type { SDKClient } from "@/adapters/sdk/contracts"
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
  if (!text) return null
  return (
    <View style={{ padding: 12 }}>
      <Text numberOfLines={4} style={{ color: colors.textPrimary }}>
        {text}
      </Text>
    </View>
  )
}

export function SDKComposer({
  onAccepted,
  active,
  initialMode,
  speech,
  onTypingChange,
  candidates,
  client,
  server,
  conversationId,
  actions: { attachComposer, replyTarget, clearReply },
}: {
  client: TextClient &
    Pick<SDKClient, "subscribe" | "stickers"> & { messages: AttachmentSender & Pick<SDKClient["messages"], "pending" | "sendSticker"> }
  server: ReturnType<typeof sdkAvatarServer>
  conversationId: string
  actions: Pick<ReturnType<typeof useMessageActions>, "attachComposer" | "replyTarget" | "clearReply">
  active: boolean
  onAccepted: () => void
  initialMode?: ComposerEntryMode
  speech: SDKClient["speech"]
  candidates: MentionCandidate[]
  onTypingChange: (typing: boolean) => void
}) {
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const [state, setState] = useState<TextState>({ value: "", phase: "loading" })
  // 输入栏只在挂载时读取 initialContent。别页改过草稿才重建，隐藏期间不随每次击键重挂录音器。
  const [externalVersion, setExternalVersion] = useState(0)
  const [inputVersion, setInputVersion] = useState(0)
  if (active && inputVersion !== externalVersion) setInputVersion(externalVersion)
  const editor = useRef<ReturnType<typeof createTextSession> | null>(null)
  const interactive = useRef<{ client: typeof client; conversationId: string } | null>(null)
  useLayoutEffect(() => {
    interactive.current = active ? { client, conversationId } : null
    return () => {
      interactive.current = null
    }
  }, [active, client, conversationId])
  function isInteractive() {
    return interactive.current?.client === client && interactive.current.conversationId === conversationId
  }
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

  // 表情是独立消息，但和附件一样须保留文字草稿，受理后才消耗引用。
  async function submitMedia(dispatch: (replyId?: string) => Promise<void>) {
    const current = editor.current
    if (!current || !isInteractive() || needsVerification(client)) return false
    const replyId = replyTarget?.id
    const accepted = await current.sendOther("media", () => {
      // 草稿落盘期间可能已经离开原会话或切换账号。
      if (current !== editor.current || !isInteractive() || needsVerification(client)) throw Error("inactive")
      return dispatch(replyId)
    })
    if (accepted && editor.current === current) {
      if (replyId) clearReply(replyId)
      onAccepted()
    }
    return accepted ?? false
  }

  function sendAttachment(selection: SelectedAttachment) {
    return submitMedia((replyId) => enqueueAttachment(client.messages, conversationId, selection, replyId))
  }

  async function sendSticker(stickerId: string) {
    if (!isInteractive() || AppState.currentState !== "active") return false
    if (editor.current?.current().phase === "sending") {
      toast.show({ type: "text", modal: false, message: "上一条消息正在发送，请稍后再试" })
      return false
    }
    return submitMedia(async (replyToMessageId) => {
      if (AppState.currentState !== "active") throw Error("inactive")
      await client.messages.sendSticker({ conversationId, stickerId, replyToMessageId })
    })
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
            if (isInteractive()) void editor.current?.resolveReview(restore, state)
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
          speech={speech}
          initialContent={state.value}
          initialMentions={state.mentions}
          currentDraft={()=>editor.current?.current()}
          onDraftChange={(value, mentions) => {
            if (isInteractive()) editor.current?.edit(value, mentions)
          }}
          disabled={state.phase === "sending" && !state.sendingText}
          sending={state.phase === "sending"}
          mentionCandidates={candidates}
          replyTarget={replyTarget}
          onClearReply={() => clearReply()}
          onSend={async (content) => {
            const current = editor.current
            if (!current || !isInteractive() || needsVerification(client)) return false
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
          stickerPicker={client.stickers && { api: client.stickers, send: sendSticker }}
        />
      ) : null}
    </View>
  )
}
