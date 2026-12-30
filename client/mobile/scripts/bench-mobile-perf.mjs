// 在同一进程交替运行两条列表路径。构造数据、对齐输出及预热不计入渲染前的 JS 计算时间。
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { buildConversationListItems } from "../src/features/messages/conversation-list-model.ts"
import { sdkConversationCard, sdkConversationItems } from "../src/features/messages/sdk-conversation-model.ts"
import {
  buildPresentedMessages,
  createMessageMentionLabelResolver,
} from "../src/domain/messages/message-presenter.ts"

const now = new Date(2026, 8, 1, 16, 0, 0)
const self = { id: "me", name: "本人", avatar: "", nickname: "" }
const user = {
  id: "u",
  name: "成员",
  avatar: "",
  nickname: "",
  type: "user",
  email: "",
  phone: "",
  online: false,
}
const contacts = { users: [user], groups: [], apps: [] }
const iterations = 100
function message(conversationId, seq, createdAt) {
  return {
    id: "message-" + seq,
    conversationId,
    seq,
    createdAt: new Date(createdAt).toISOString(),
    sender: { type: "user", id: user.id },
    body: { type: "text", content: "测试消息 " + seq },
    clientMessageId: "client-" + seq,
    reactionVersion: 0,
    reactions: [],
  }
}

function measure(name, operations) {
  const timings = operations.map(() => [])
  for (let round = -10; round < iterations; round++) {
    for (let i = 0; i < operations.length; i++) {
      const index = (i + round + 10) % operations.length
      const start = performance.now()
      const result = operations[index].run()
      const elapsed = performance.now() - start
      assert.equal(result.length, operations[index].rows)
      if (round >= 0) timings[index].push(elapsed)
    }
  }
  console.log(
    JSON.stringify({
      场景: name,
      样本数: iterations,
      单位: "ms",
      结果: operations.map(({ label, rows }, index) => {
        const values = timings[index].sort((a, b) => a - b)
        const percentile = (p) => Number(values[Math.ceil(p * values.length) - 1].toFixed(3))
        return { 路径: label, 行数: rows, p50: percentile(0.5), p95: percentile(0.95) }
      }),
    }),
  )
}

for (const [rows, today] of [
  [55, 20],
  [500, 0],
  [500, 100],
  [500, 500],
  [2000, 200],
]) {
  const latestMessages = new Map()
  const cards = Array.from({ length: rows }, (_, i) => {
    const id = "chat-" + i
    const createdAt = now.getTime() - i * 10000 - (i >= today ? 86400000 : 0)
    const latest = message(id, i + 1, createdAt)
    latestMessages.set(id, latest)
    return {
      id,
      type: i % 3 === 0 ? "group" : "direct",
      name: "会话" + i,
      createdAt,
      hidden: false,
      pinned: i % 61 === 0,
      muted: i % 9 === 0,
      unreadCount: i % 5 === 0 ? 1 : 0,
      mentioned: false,
      isBuiltinAssistant: false,
      lastMessageSeq: i + 1,
      lastReadSeq: i,
      lastMessage: {
        id: latest.id,
        type: "text",
        createdAt,
        summary: latest.body.content,
        revoked: false,
        senderId: user.id,
        senderName: user.name,
      },
    }
  })
  // 原版进入 buildConversationListItems 时已拿到规范化会话和末条消息；SDK 入口拿到 SDK 会话卡。
  const conversations = cards.map((card) => sdkConversationCard(card))
  const original = () =>
    buildConversationListItems({
      contacts,
      conversations,
      latestMessages,
      currentUserId: self.id,
      keyword: "",
      now,
    })
  const sdk = () => sdkConversationItems(cards, self.id, now)
  assert.deepEqual(original(), sdk(), "列表行内容或顺序不同，不能比较")
  measure("列表建模 · 当天 " + today + " 条", [
    { label: "原版", rows, run: original },
    { label: "SDK", rows, run: sdk },
  ])
}

const conversation = { id: "chat", name: "测试群", type: "group", members: [] }
const resolveMentionLabel = createMessageMentionLabelResolver({ conversation, contacts, currentUser: self })
const history = Array.from({ length: 800 }, (_, i) =>
  message(conversation.id, 800 - i, now.getTime() - i * 60000),
)
measure(
  "共用聊天展示模型 · 不含数据库和网络",
  [20, 40, 400, 800].map((rows) => {
    const messages = history.slice(0, rows)
    return {
      label: "共用",
      rows,
      run: () =>
        buildPresentedMessages({ contacts, conversation, currentUser: self, messages, resolveMentionLabel }),
    }
  }),
)
