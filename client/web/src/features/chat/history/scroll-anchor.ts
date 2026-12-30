import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
export function scrollToBottom(viewport: HTMLDivElement) {
  viewport.scrollTop = viewport.scrollHeight
}

export function isNearBottom(viewport: HTMLDivElement) {
  return (
    viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 80
  )
}

export type ScrollSnapshot = {
  anchorMessageId: string | null
  anchorTop: number | null
  scrollHeight: number
  scrollTop: number
}

export function createScrollSnapshot(
  viewport: HTMLDivElement,
  anchorMessageId: string | null
): ScrollSnapshot {
  return {
    anchorMessageId,
    anchorTop: getMessageTop(viewport, anchorMessageId),
    scrollHeight: viewport.scrollHeight,
    scrollTop: viewport.scrollTop,
  }
}

export function restoreScrollPositionAfterPrepend(
  viewport: HTMLDivElement,
  snapshot: ScrollSnapshot
) {
  const nextAnchorTop = getMessageTop(viewport, snapshot.anchorMessageId)
  if (snapshot.anchorTop !== null && nextAnchorTop !== null) {
    viewport.scrollTop += nextAnchorTop - snapshot.anchorTop
    return
  }

  viewport.scrollTop =
    snapshot.scrollTop + (viewport.scrollHeight - snapshot.scrollHeight)
}

function getMessageTop(
  viewport: HTMLDivElement,
  messageId: string | null
): number | null {
  if (!messageId) {
    return null
  }

  const messageElement = findMessageElement(viewport, messageId)

  return messageElement?.getBoundingClientRect().top ?? null
}

export function findMessageElement(
  viewport: HTMLDivElement,
  messageId: string
): HTMLElement | undefined {
  return Array.from(
    viewport.querySelectorAll<HTMLElement>("[data-conversation-message-id]")
  ).find((element) => element.dataset.conversationMessageId === messageId)
}

export function getAppendedMessages(
  messages: ConversationPanelMessage[],
  previousLastMessageId: string | null,
  previousMessagesLength: number
) {
  const previousLastMessageIndex = previousLastMessageId
    ? messages.findIndex((message) => message.id === previousLastMessageId)
    : -1

  if (previousLastMessageIndex >= 0) {
    return messages.slice(previousLastMessageIndex + 1)
  }

  return messages.slice(previousMessagesLength)
}
