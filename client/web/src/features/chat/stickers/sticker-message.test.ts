import { describe, expect, it, vi } from "vitest"
import type { Message } from "@sdk"
import {
  normalizeClientMessageBody,
  normalizeMessage,
} from "@/lib/client-api/message-normalizers"
import { isMessageForwardable } from "@/features/chat/messages/message-actions"
import { createComposerSenders } from "@/features/chat/composer-send"
import { toMessage } from "@/sdk/messages"

const sticker = { type: "sticker", sticker_id: "builtin:0002" } as const
const expected = { type: "sticker", stickerId: sticker.sticker_id }
const row = {
  conversation_id: "topic",
  sender: { type: "user", id: "u" },
  created_at: "2026-01-01T00:00:00Z",
  seq: 1,
  id: "m",
  body: sticker,
  summary: "[表情] 收到",
} as const

describe("表情消息", () => {
  it("支持多层合并转发，保留条目摘要，错误的 ID 降级为不支持", () => {
    const item = {
      sender_name: "小林",
      sender_type: "user",
      sent_at: row.created_at,
      summary: row.summary,
    }
    const nested = {
      type: "forward_bundle",
      item_count: 1,
      items: [{ ...item, body: sticker }],
    } as const
    const bundle = normalizeClientMessageBody({
      type: "forward_bundle",
      item_count: 1,
      items: [{ ...item, body: { ...nested, items: [...nested.items] } }],
    })
    expect(bundle).toMatchObject({
      type: "forward_bundle",
      items: [{ body: { items: [{ body: expected, summary: row.summary }] } }],
    })
    expect(
      normalizeClientMessageBody({ type: "sticker", sticker_id: " " })
    ).toEqual({ type: "unsupported" })
    expect(isMessageForwardable(normalizeMessage(row))).toBe(true)
  })
  it("待发和失败仍是表情，重试使用本地任务，撤回覆盖旧摘要", () => {
    const retry = vi.fn()
    const raw: Message = {
      body: sticker,
      sender: row.sender,
      conversation_id: row.conversation_id,
      conversationId: row.conversation_id,
      clientMessageId: "pending-sticker",
      localId: 4,
      localCreatedAt: 100,
      sendStatus: "failed",
    }
    const pending = toMessage(retry, raw)
    expect(pending.body).toEqual(expected)
    expect(isMessageForwardable(pending)).toBe(false)
    pending.retry?.()
    expect(retry).toHaveBeenCalledWith(4)
    const revoked = toMessage(retry, {
      ...row,
      localId: raw.localId,
      conversationId: row.conversation_id,
      clientMessageId: raw.clientMessageId,
      sendStatus: "sent",
      revoked_at: row.created_at,
    })
    expect(revoked.body.type).toBe("revoked")
    expect(revoked.summary).toBeUndefined()
  })
  it("话题只提交表情和引用，未受理时不消耗引用", async () => {
    const sendConversationSticker = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(normalizeMessage(row))
    const onAccepted = vi.fn()
    const send = createComposerSenders(
      {
        sendConversationSticker,
        sendConversationText: vi.fn(),
        sendConversationImage: vi.fn(),
        sendConversationFile: vi.fn(),
        sendConversationVideo: vi.fn(),
        sendConversationVoice: vi.fn(),
        sendConversationMarkdown: vi.fn(),
        sendConversationLink: vi.fn(),
        returnToLatestConversationMessages: vi.fn(),
      },
      {
        conversationId: "topic",
        replyToMessageId: "quote",
        draft: "保留的草稿",
        richTextMode: true,
        onAccepted,
      }
    )
    await send.sendStickerMessage(sticker.sticker_id)
    expect(onAccepted).not.toHaveBeenCalled()
    await send.sendStickerMessage(sticker.sticker_id)
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(sendConversationSticker).toHaveBeenLastCalledWith(
      "topic",
      sticker.sticker_id,
      { replyToMessageId: "quote" }
    )
  })
})
