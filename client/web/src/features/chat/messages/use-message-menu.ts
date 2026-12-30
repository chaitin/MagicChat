import * as React from "react"
import { useSdk } from "@/sdk/context"
import { changeFavorite } from "../stickers/sticker-actions"
import type { MessageBubbleProps } from "./message-equality"
import {
  copyMessageToClipboard,
  getMessageCopyText,
  getSelectedTextWithinElement,
} from "./message-copy"

export type MessageActionOptions = {
  canRevoke?: boolean
  copyDisabled?: boolean
  hideCopy?: boolean
  onCopy?: () => void
  onAddSticker?: () => void
  onCreateTopic?: () => void
  onForward?: () => void
  onMultiSelect?: () => void
  onReply?: () => void
  onRevoke?: () => void
}

export function useMessageMenu(
  {
    message,
    mentionLabelResolver,
    onCreateTopic,
    onForward,
    onMultiSelect,
    canReply = true,
    onReply,
    onRevoke,
  }: MessageBubbleProps,
  bubbleRef: React.RefObject<HTMLDivElement | null>
) {
  const copyText = getMessageCopyText(message, mentionLabelResolver)
  const client = useSdk()?.client
  const body = message.body
  const canAddSticker =
    client?.stickers && !message.deliveryStatus && !message.virtualType
  const selectedCopyTextRef = React.useRef("")
  function handleMessageContextMenu() {
    selectedCopyTextRef.current = getSelectedTextWithinElement(
      bubbleRef.current
    )
  }

  function handleCopyMessage() {
    const selectedText = selectedCopyTextRef.current
    selectedCopyTextRef.current = ""

    void copyMessageToClipboard(
      message,
      selectedText,
      bubbleRef.current,
      mentionLabelResolver
    )
  }

  function handleMoreActionsOpenChange(open: boolean) {
    if (open) {
      selectedCopyTextRef.current = ""
    }
  }

  const messageActionOptions: MessageActionOptions = {
    canRevoke: Boolean(onRevoke) && message.canRevoke,
    copyDisabled: !copyText,
    hideCopy:
      body.type === "image" || body.type === "video" || body.type === "sticker",
    onAddSticker:
      canAddSticker && body.type === "sticker"
        ? () => void changeFavorite(client, body.stickerId, true)
        : undefined,
    onCopy: handleCopyMessage,
    onCreateTopic:
      onCreateTopic && !message.topic
        ? () => onCreateTopic(message)
        : undefined,
    onForward: onForward ? () => onForward(message) : undefined,
    onMultiSelect: onMultiSelect ? () => onMultiSelect(message) : undefined,
    onReply: canReply && onReply ? () => onReply(message) : undefined,
    onRevoke: onRevoke ? () => onRevoke(message) : undefined,
  }
  return {
    messageActionOptions,
    handleMessageContextMenu,
    handleMoreActionsOpenChange,
  }
}
