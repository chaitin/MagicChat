import type {
  ClientDataContextValue as Data,
  ClientConversationMessageState as State,
} from "@/lib/client-data-context"
import type { useConversationDrafts } from "@/hooks/use-conversation-drafts"
import type { ClientMessage, ImageCaptionType } from "@/lib/client-data-api"
import type { VoiceMessageRecording } from "@/lib/voice-message"
function normalizeSingleLinkMessageURL(content: string) {
  const value = content.trim()
  if (!value || /\s/.test(value)) {
    return null
  }

  const linkCandidate = value.toLowerCase().startsWith("www.")
    ? `https://${value}`
    : value

  try {
    const url = new URL(linkCandidate)
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null
    }
    if (!url.hostname) {
      return null
    }

    return url.toString()
  } catch {
    return null
  }
}
type Actions = Pick<
  Data,
  | "sendConversationFile"
  | "sendConversationImage"
  | "sendConversationSticker"
  | "sendConversationVideo"
  | "sendConversationVoice"
  | "sendConversationLink"
  | "sendConversationText"
  | "sendConversationMarkdown"
  | "returnToLatestConversationMessages"
>
export function composerSend(
  actions: Actions,
  {
    flushDrafts,
    updateConversationDraft,
  }: Pick<
    ReturnType<typeof useConversationDrafts>,
    "flushDrafts" | "updateConversationDraft"
  >,
  {
    conversationId,
    state,
    draft,
    replyToMessageId,
    richTextMode,
  }: {
    conversationId: string
    state: State | undefined
    draft: string
    replyToMessageId?: string
    richTextMode: boolean
  }
) {
  return createComposerSenders(actions, {
    conversationId,
    state,
    draft,
    replyToMessageId,
    richTextMode,
    onAccepted() {
      // 受理期间用户可能已切换会话或选择了新引用。
      if (replyToMessageId) {
        updateConversationDraft(conversationId, (currentDraft) =>
          currentDraft.replyTarget?.id === replyToMessageId
            ? { ...currentDraft, replyTarget: null }
            : currentDraft
        )
        flushDrafts()
      }
    },
  })
}
export function createComposerSenders(
  actions: Actions,
  {
    conversationId,
    state,
    draft,
    replyToMessageId,
    richTextMode,
    onAccepted,
  }: {
    conversationId: string
    state?: State
    draft: string
    replyToMessageId?: string
    richTextMode: boolean
    onAccepted: () => void
  }
) {
  async function submit(send: () => Promise<ClientMessage | null>) {
    if (!conversationId) return null
    if (state?.viewMode === "history")
      actions.returnToLatestConversationMessages(conversationId)
    const accepted = await send()
    if (accepted) onAccepted()
    return accepted
  }
  async function sendMessage(contentOverride?: string) {
    const content = (contentOverride ?? draft).trim()
    if (!content || state?.sending) return false
    const link = normalizeSingleLinkMessageURL(content)
    const send = link
      ? actions.sendConversationLink
      : richTextMode
        ? actions.sendConversationMarkdown
        : actions.sendConversationText
    return Boolean(
      await submit(() =>
        send(conversationId, link ?? content, { replyToMessageId })
      )
    )
  }
  return {
    sendMessage,
    async sendFileMessage(file: File) {
      if (state?.sending) return null
      return submit(() =>
        actions.sendConversationFile(conversationId, file, { replyToMessageId })
      )
    },
    async sendStickerMessage(stickerId: string) {
      if (state?.sending || !stickerId) return null
      return submit(() =>
        actions.sendConversationSticker(conversationId, stickerId, {
          replyToMessageId,
        })
      )
    },
    async sendImageMessage(
      image: File,
      caption: string,
      captionType: ImageCaptionType
    ) {
      if (state?.sending) return null
      return submit(() =>
        actions.sendConversationImage(conversationId, image, {
          caption,
          captionType,
          replyToMessageId,
        })
      )
    },
    sendVideoMessage(
      video: File,
      caption: string,
      captionType: ImageCaptionType
    ) {
      return submit(() =>
        actions.sendConversationVideo(conversationId, video, {
          caption,
          captionType,
          replyToMessageId,
        })
      )
    },
    async sendVoiceMessage(voice: VoiceMessageRecording) {
      if (state?.sending) return null
      return submit(() =>
        actions.sendConversationVoice(conversationId, voice, {
          replyToMessageId,
        })
      )
    },
  }
}
