import type { Client, Message } from "@sdk"
import type {
  ClientDataContextValue as Data,
  SendConversationMessageOptions,
} from "@/lib/client-data-context"
import { isValidCardSendInput } from "@/lib/card-input"
import { normalizeConversationDraft } from "@/lib/conversation-drafts"
import { createDraftMentionTemplate } from "@/lib/conversation-composer"
import { normalizeSingleLinkMessageURL } from "./composer-send"
import { sdkError } from "@/sdk/errors"
import { toMessage, type RetryMessage } from "@/sdk/messages"
import { toast } from "sonner"
export type SendActions = Pick<
  Data,
  | "sendConversationText"
  | "forwardConversationMessages"
  | "sendConversationMarkdown"
  | "sendConversationLink"
  | "sendConversationCard"
  | "sendConversationFile"
  | "sendConversationImage"
  | "sendConversationSticker"
  | "sendConversationVideo"
  | "sendConversationVoice"
>
export function messageSenders(
  client: Client,
  retry: RetryMessage
): SendActions {
  async function accept(send: () => Promise<Message>) {
    try {
      return toMessage(retry, await send())
    } catch (e) {
      toast.error(sdkError(e))
      return null
    }
  }
  function sender(type: "text" | "markdown" | "link") {
    return async (
      conversationId: string,
      value: string,
      o?: SendConversationMessageOptions
    ) => {
      const content = value.trim()
      if (!content) return null
      const body = type === "link" ? { type, url: content } : { type, content }
      const editor = o?.draftEditor
      if (!editor)
        return accept(() =>
          client.messages.send({
            conversationId,
            body,
            replyToMessageId: o?.replyToMessageId,
          })
        )
      return accept(() =>
        editor.send(
          editor.current(),
          (saved) => {
            const draft = normalizeConversationDraft(saved)
            if (!draft || draft.replyTarget?.id !== o?.replyToMessageId)
              throw Error("draft_changed")
            const text = createDraftMentionTemplate(
              draft.text,
              draft.mentions
            ).trim()
            const normalized =
              type === "link" ? normalizeSingleLinkMessageURL(text) : text
            if (normalized !== content) throw Error("draft_changed")
            return type === "link"
              ? { type, url: normalized }
              : { type, content: normalized }
          },
          o?.replyToMessageId
        )
      )
    }
  }
  return {
    sendConversationText: sender("text"),
    forwardConversationMessages: (input) => client.messages.forward(input),
    sendConversationMarkdown: sender("markdown"),
    sendConversationLink: sender("link"),
    async sendConversationCard(conversationId, card, options) {
      if (!conversationId || !isValidCardSendInput(card)) return null
      return accept(() =>
        client.messages.send({
          conversationId,
          replyToMessageId: options?.replyToMessageId,
          body:
            card.type === "entity_card"
              ? {
                  type: "entity_card",
                  entity_id: card.entityId.trim(),
                  entity_type: card.entityType,
                }
              : {
                  type: "card",
                  title: card.title.trim(),
                  description: card.description.trim(),
                  url: card.url.trim(),
                },
        })
      )
    },
    sendConversationFile: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendFile({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
        })
      ),
    sendConversationSticker: (conversationId, stickerId, o) =>
      accept(() =>
        client.messages.sendSticker({
          conversationId,
          stickerId,
          replyToMessageId: o?.replyToMessageId,
        })
      ),
    sendConversationImage: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendImage({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
          caption: o?.caption,
          captionType: o?.captionType,
        })
      ),
    sendConversationVideo: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendVideo({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
          caption: o?.caption,
          captionType: o?.captionType,
        })
      ),
    sendConversationVoice: (conversationId, voice, o) =>
      accept(() =>
        client.messages.sendVoice({
          conversationId,
          source: voice.blob,
          name: "voice-message.webm",
          durationMs: voice.durationMS,
          transcript: voice.transcript,
          replyToMessageId: o?.replyToMessageId,
        })
      ),
  }
}
