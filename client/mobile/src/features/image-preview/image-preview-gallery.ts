import { getMessageImageFileIds, type MessageResourceSource } from "@/domain/messages/message-presenter"

export type ImagePreviewGalleryItem = {
  fileId: string
  messageId: string
  seq: number
}

export function buildImagePreviewGallery(
  messages: readonly MessageResourceSource[]
): ImagePreviewGalleryItem[] {
  const imagesByMessageId = new Map<string, ImagePreviewGalleryItem>()

  for (const [position, message] of messages.entries()) {
    const ids = getMessageImageFileIds(message.body)
    for (const [index, fileId] of ids.entries()) {
      // Forwarded record rows keep their document order; this is only a gallery sort key.
      if (fileId) imagesByMessageId.set(message.id + ":" + index, { fileId, messageId: message.id, seq: message.seq ?? position })
    }
  }

  return Array.from(imagesByMessageId.values()).sort(
    (left, right) => left.seq - right.seq
  )
}
