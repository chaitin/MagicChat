import type { Message, Page } from "@sdk"
import type {
  ClientMessage,
  ClientMessageList,
  MessageResponse,
} from "@/lib/client-api/types"
import { normalizeProjectedMessage } from "@/lib/client-api/message-normalizers"
import { messagePageLimit } from "@/lib/client-data-state"
import { displayMessage, displayTime } from "../../../shared/sdk-display"
export type RetryMessage = (localId: Message["localId"]) => void
export function toMessage(retry: RetryMessage, row: Message): ClientMessage {
  const pending = row.sendStatus !== "sent"
  const envelope = displayMessage(row)
  const raw = envelope as MessageResponse
  if (pending) {
    raw.id = "local:" + row.localId
    raw.created_at = displayTime(row.localCreatedAt)
    raw.seq = 0 // 待发消息没有服务端序号，不参与已读和翻页。
    // 暂存件尚无服务端文件 ID，不让预览组件提前取址。
    const labels: Record<string, string> = {
      file: "文件",
      image: "图片",
      video: "视频",
      voice: "语音",
      entity_card: "名片",
    }
    const kind = row.body?.type
    if (typeof kind === "string" && Object.hasOwn(labels, kind)) {
      raw.body = {
        type: "text",
        content:
          "[" +
          labels[kind] +
          "] " +
          (kind === "voice"
            ? (row.body?.transcript ?? "")
            : (row.body?.name ?? "")),
      }
    }
  }
  // 本地附件气泡使用上面的占位正文；仅正式消息直接消费 SDK 校验过的投影。
  const projected = row.sendStatus === "sent" ? row.parsedBody : undefined
  const message = normalizeProjectedMessage(
    raw,
    envelope.revoked
      ? { type: "revoked" }
      : projected?.type === "unknown"
        ? { type: "unsupported" }
        : projected
  )
  message.uiChoice = row.uiChoice
  if (row.summary && message.body.type !== "revoked")
    message.summary = row.summary
  if (pending) {
    if (row.attachmentRef?.type === "pending" && row.body?.type === "image") {
      message.pendingImageId = row.attachmentRef.localId
    }
    message.deliveryStatus = row.sendStatus === "failed" ? "failed" : "sending"
    if (message.deliveryStatus === "failed")
      message.retry = () => retry(row.localId)
  }
  return message
}

export function windowPage(retry: RetryMessage, page: Page): ClientMessageList {
  const messages = page.messages.map((m) => toMessage(retry, m))
  const confirmed = messages.filter((m) => !m.deliveryStatus)
  return {
    messages,
    page: {
      limit: messagePageLimit,
      oldestSeq: confirmed[0]?.seq ?? 0,
      newestSeq: confirmed.at(-1)?.seq ?? 0,
      hasMoreBefore: page.hasMoreBefore,
      hasMoreAfter: page.hasMoreAfter,
    },
  }
}
