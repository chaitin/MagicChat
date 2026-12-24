import assert from "node:assert/strict"
import test from "node:test"

import type { ClientTopicSourceMessage, ClientUser } from "@/core/models"
import { buildPresentedTopicSourceMessage } from "@/domain/messages/message-presenter"

const CURRENT_USER: ClientUser = {
  avatar: "/avatars/me.webp",
  createdAt: "2026-08-01T00:00:00Z",
  email: "me@example.com",
  id: "user-me",
  lastOnlineAt: null,
  name: "当前用户",
  nickname: "我",
  phone: "",
  status: "active",
}

test("presents a topic source message without revoke capability", () => {
  const sourceMessage: ClientTopicSourceMessage = {
    body: { content: "由我发起的话题", type: "text" },
    createdAt: "2026-08-25T12:00:00Z",
    id: "message-1",
    replyTo: {
      id: "quoted-message",
      sender: { id: "user-1", name: "Alice", type: "user" },
      seq: 7,
      summary: "被引用的消息",
    },
    revokedAt: null,
    sender: {
      avatar: "/avatars/old.webp",
      id: CURRENT_USER.id,
      name: "旧名称",
      type: "user",
    },
    seq: 8,
    summary: "由我发起的话题",
  }

  const presented = buildPresentedTopicSourceMessage({
    contacts: { apps: [], groups: [], users: [] },
    currentUser: CURRENT_USER,
    resolveMentionLabel: () => undefined,
    sourceMessage,
  })

  assert.equal(presented.author, "我")
  assert.equal(presented.avatar, CURRENT_USER.avatar)
  assert.equal(presented.role, "me")
  assert.equal(presented.canRevoke, false)
  assert.deepEqual(presented.body, sourceMessage.body)
  assert.deepEqual(presented.replyTo, {
    id: "quoted-message",
    author: "Alice",
    summary: "被引用的消息",
  })
})

test("resolves a topic source sender from loaded contacts", () => {
  const presented = buildPresentedTopicSourceMessage({
    contacts: {
      apps: [],
      groups: [],
      users: [
        {
          avatar: "/avatars/alice.webp",
          email: "alice@example.com",
          id: "user-1",
          lastOnlineAt: null,
          name: "Alice",
          nickname: "小艾",
          online: true,
          phone: "",
          type: "user",
        },
      ],
    },
    currentUser: CURRENT_USER,
    fallbackSender: {
      avatar: "/avatars/fallback.webp",
      id: "user-1",
      name: "备用名称",
      type: "user",
    },
    resolveMentionLabel: () => undefined,
    sourceMessage: {
      body: { content: "来源消息", type: "text" },
      createdAt: "2026-08-25T12:00:00Z",
      id: "message-2",
      revokedAt: null,
      sender: { avatar: "", id: "user-1", name: "", type: "user" },
      seq: 9,
      summary: "来源消息",
    },
  })

  assert.equal(presented.author, "小艾")
  assert.equal(presented.avatar, "/avatars/alice.webp")
  assert.equal(presented.role, "other")
})
