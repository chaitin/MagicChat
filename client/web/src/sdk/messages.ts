import type { Message, Page } from "@sdk"
import type {
  ClientMessage,
  ClientMessageList,
  MessageResponse,
} from "@/lib/client-api/types"
import { normalizeMessage } from "@/lib/client-api/message-normalizers"
import { messagePageLimit } from "@/lib/client-data-state"
export type RetryMessage = (localId: Message["localId"]) => void
export function toMessage(retry: RetryMessage, row: Message): ClientMessage {
  const pending = row.sendStatus !== "sent"
  const raw: MessageResponse = {
    ...(row as MessageResponse),
    revoked_at: typeof row.revoked_at === "string" ? row.revoked_at : undefined,
  }
  if (pending) {
    raw.id = "local:" + row.localId
    raw.created_at = new Date(Number(row.localCreatedAt)).toISOString()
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
  const message = normalizeMessage(raw)
  if (row.summary && message.body.type !== "revoked") message.summary = row.summary
  if (pending) {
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
