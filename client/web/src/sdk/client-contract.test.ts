import { describe, expect, it, vi } from "vitest"
import type { Conversation, Message } from "@sdk"
import { cards } from "./conversations"
import { toMessage } from "./messages"
import { uploadNeedsConfirmation } from "@/features/chat/stickers/sticker-actions"

const time = Date.UTC(2026, 6, 7, 8)
const row = {
  sendStatus: "sent",
  localId: 1,
  id: "m",
  seq: 8,
  conversationId: "room",
  conversation_id: "room",
  clientMessageId: "local-key",
  createdAt: time,
  senderId: "user",
  senderType: "user",
  replyToMessageId: "quoted",
  parsedBody: { type: "text", content: "标准正文" },
} satisfies Message

describe("消费 SDK 的领域字段与写入建议", () => {
  it("会话使用投影时间、话题名称及提及/投票位置，已读使用本地有效值", () => {
    const [card] = cards([
      {
        id: "room",
        type: "topic",
        name: "兜底",
        topicName: "话题标题",
        lastMessageAt: time,
        lastReadSeq: 7,
        confirmedReadSeq: 2,
        lastMentionedSeq: 8,
        lastChoiceSeq: 9,
      } as Conversation,
    ])
    expect(card).toMatchObject({
      name: "话题标题",
      lastReadSeq: 7,
      lastMentionedSeq: 8,
      lastChoiceSeq: 9,
      lastMessageAt: new Date(time).toISOString(),
    })
    const [revoked] = cards([
      {
        id: "room",
        type: "group",
        lastMessage: { revoked: true, summary: "隐藏旧摘要" },
      } as Conversation,
    ])
    expect(revoked.lastMessageSummary).not.toContain("隐藏旧摘要")
  })
  it("不需要原始时间、发送人和引用字段，撤回标记优先于仍存在的正文", () => {
    expect(toMessage(vi.fn(), row)).toMatchObject({
      sender: { type: "user", id: "user" },
      replyToMessageId: "quoted",
      createdAt: new Date(time).toISOString(),
      clientMessageId: "local-key",
    })
    expect(toMessage(vi.fn(), { ...row, revoked: true }).body.type).toBe(
      "revoked"
    )
    expect(toMessage(vi.fn(), { ...row, revokedAt: time }).body.type).toBe(
      "revoked"
    )
    expect(() =>
      toMessage(vi.fn(), { ...row, conversation_id: "other" })
    ).toThrow()
    expect(() =>
      toMessage(vi.fn(), { ...row, sender: { type: "user", id: "other" } })
    ).toThrow()
  })
  it("优先使用执行证据，旧 outcome 不再把明确拒绝当作未知或把未知写入当成可重复", () => {
    for (const execution of ["not_started", "rejected"]) {
      expect(
        uploadNeedsConfirmation({
          execution,
          recovery: "none",
          outcome: "unknown",
        })
      ).toBe(false)
    }
    expect(
      uploadNeedsConfirmation({
        execution: "unknown",
        recovery: "reconcile",
        code: "offline",
        category: "validation",
      })
    ).toBe(true)
  })
})
