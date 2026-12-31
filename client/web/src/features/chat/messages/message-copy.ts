import { uiPublicText } from "@magicchat/client-sdk/messages"
import { toast } from "sonner"
import { formatClientMessageBodySummary } from "@/lib/client-data-api"
import {
  formatMentionTemplateText,
  type MentionLabelResolver,
} from "@/lib/message-mentions"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"

export async function copyMessageToClipboard(
  message: Pick<ConversationPanelMessage, "body">,
  selectedText: string,
  messageElement: HTMLElement | null,
  mentionLabelResolver: MentionLabelResolver
) {
  const text =
    (selectedText.trim()
      ? selectedText
      : getSelectedTextWithinElement(messageElement)) ||
    getMessageCopyText(message, mentionLabelResolver)
  if (!text) {
    toast.error("没有可复制内容")
    return
  }

  try {
    await writeClipboardText(text)
    toast.success("已复制")
  } catch {
    toast.error("复制失败")
  }
}

export function getSelectedTextWithinElement(element: HTMLElement | null) {
  if (!element) {
    return ""
  }

  const selection = window.getSelection()
  const selectedText = selection?.toString() ?? ""
  if (!selection || selection.isCollapsed || !selectedText.trim()) {
    return ""
  }

  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (rangeIntersectsElement(selection.getRangeAt(index), element)) {
      return selectedText
    }
  }

  return ""
}

function rangeIntersectsElement(range: Range, element: HTMLElement) {
  try {
    return range.intersectsNode(element)
  } catch {
    return false
  }
}

export function getMessageCopyText(
  message: Pick<ConversationPanelMessage, "body">,
  mentionLabelResolver: MentionLabelResolver
) {
  switch (message.body.type) {
    case "ui":
      return uiPublicText(message.body)
    case "file":
      return message.body.name
    case "sticker":
    case "image":
    case "video":
      return ""
    case "voice":
      return ""
    case "revoked":
      return ""
    case "unsupported":
      return ""
    case "link":
      return message.body.url
    case "card":
      return `${message.body.title}\n${message.body.description}\n${message.body.url}`
    case "chart":
      return `${message.body.title}\n${message.body.description}`
    case "markdown":
    case "text":
      return formatMentionTemplateText(
        message.body.content,
        mentionLabelResolver
      )
    case "choice":
      return formatClientMessageBodySummary(message.body)
    case "forward_bundle":
      return formatClientMessageBodySummary(message.body)
    case "system_event":
      return formatClientMessageBodySummary(message.body)
  }
}

async function writeClipboardText(text: string) {
  if (!window.isSecureContext || !navigator.clipboard?.writeText) {
    throw new Error("clipboard is unavailable")
  }

  await navigator.clipboard.writeText(text)
}
