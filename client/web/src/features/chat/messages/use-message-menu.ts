import * as React from "react"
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
    hideCopy: message.body.type === "image" || message.body.type === "video",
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
