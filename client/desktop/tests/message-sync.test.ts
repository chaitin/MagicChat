import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"
import ts from "typescript"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (
        specifier.startsWith(".") &&
        (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND"
      )
        return nextResolve(`${specifier}.ts`, context)
      throw error
    }
  },
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context)
    if (!url.endsWith(".ts")) return loaded
    return {
      ...loaded,
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    }
  },
})

const { AccountDatabase } = await import("../src/main/account/account-database.ts")
const { ConversationManager } = await import("../src/main/account/conversation-manager.ts")

const message = (conversationId: string, seq: number) => ({
  conversationId,
  id: `m${seq}`,
  seq,
  createdAt: "2026-01-01T00:00:00Z",
  senderId: "user",
  senderType: "user" as const,
  senderName: "",
  bodyType: "text",
  content: "hello",
  clientMessageId: "",
  deliveryStatus: "",
  payload: { id: `m${seq}` },
})

test("desktop skips unchanged and large gaps, and fetches a large gap only when opened", async () => {
  const database = new AccountDatabase(":memory:")
  try {
    const stored = (id: string, seq: number) => ({
      id,
      type: "group",
      name: id,
      memberCount: 2,
      avatar: "",
      avatarType: "group",
      avatarId: id,
      createdAt: "2026-01-01T00:00:00Z",
      lastMessageAt: null,
      lastMessageSummary: "",
      pinned: false,
      notificationMuted: false,
      isBuiltinAssistant: false,
      unreadCount: 0,
      lastMessageSeq: seq,
      payload: {},
    })
    database.upsertCurrentConversations([
      stored("same", 5),
      stored("changed", 0),
      stored("large", 0),
    ] as never)
    database.commitSyncedMessages("same", [message("same", 5) as never], 5)
    const requests: string[] = []
    const client = {
      get: async (url: string) => {
        requests.push(url)
        if (url === "/api/client/conversations")
          return {
            conversations: [
              {
                id: "same",
                type: "group",
                name: "same",
                created_at: "2026-01-01T00:00:00Z",
                last_message_seq: 5,
              },
              {
                id: "changed",
                type: "group",
                name: "changed",
                created_at: "2026-01-01T00:00:00Z",
                last_message_seq: 1,
              },
              {
                id: "large",
                type: "group",
                name: "large",
                created_at: "2026-01-01T00:00:00Z",
                last_message_seq: 200,
              },
            ],
          }
        if (url.includes("/changed/messages"))
          return {
            messages: [
              {
                id: "m1",
                conversation_id: "changed",
                seq: 1,
                created_at: "2026-01-01T00:00:00Z",
                sender: { id: "user", type: "user" },
                body: { type: "text", content: "hello" },
              },
            ],
            page: { has_more_before: false, has_more_after: false },
          }
        if (url.includes("/large/messages"))
          return { messages: [], page: { has_more_before: false, has_more_after: false } }
        throw new Error(`unexpected request: ${url}`)
      },
    }
    const manager = new ConversationManager(
      database,
      client as never,
      "user",
      "user",
      () => undefined,
    )
    await manager.refresh()
    assert.deepEqual(
      requests.filter((url) => url.includes("/messages")),
      ["/api/client/conversations/changed/messages?limit=1"],
    )
    assert.equal(database.getMessageSyncSeq("changed"), 1)
    assert.equal(database.getMessageSyncSeq("large"), 0)
    await manager.refresh()
    assert.equal(requests.filter((url) => url.includes("/messages")).length, 1)
    await manager.ensureLatestOnOpen("large")
    assert.equal(requests.filter((url) => url.includes("/large/messages")).length, 1)
  } finally {
    database.close()
  }
})

test("desktop catches up all missing messages through 20-item pages", async () => {
  const database = new AccountDatabase(":memory:")
  try {
    database.upsertCurrentConversations([
      {
        id: "chat",
        type: "group",
        name: "chat",
        memberCount: 2,
        avatar: "",
        avatarType: "group",
        avatarId: "chat",
        createdAt: "2026-01-01T00:00:00Z",
        lastMessageAt: null,
        lastMessageSummary: "",
        pinned: false,
        notificationMuted: false,
        isBuiltinAssistant: false,
        unreadCount: 0,
        lastMessageSeq: 20,
        payload: {},
      } as never,
    ])
    database.commitSyncedMessages("chat", [message("chat", 20) as never], 20)
    const pages: number[] = []
    const manager = new ConversationManager(
      database,
      {
        get: async (url: string) => {
          if (url === "/api/client/conversations")
            return {
              conversations: [
                {
                  id: "chat",
                  type: "group",
                  name: "chat",
                  created_at: "2026-01-01T00:00:00Z",
                  last_message_seq: 61,
                },
              ],
            }
          const seq = Number(new URL(url, "http://example.test").searchParams.get("after_seq"))
          pages.push(seq)
          const end = Math.min(seq + 20, 61)
          return {
            messages: Array.from({ length: end - seq }, (_, i) => ({
              id: `m${seq + i + 1}`,
              conversation_id: "chat",
              seq: seq + i + 1,
              created_at: "2026-01-01T00:00:00Z",
              sender: { id: "user", type: "user" },
              body: { type: "text", content: "hello" },
            })),
            page: { has_more_before: true, has_more_after: end < 61 },
          }
        },
      } as never,
      "user",
      "user",
      () => undefined,
    )
    await manager.refresh()
    assert.deepEqual(pages, [20, 40, 60])
    assert.equal(database.getMessageSyncSeq("chat"), 61)
  } finally {
    database.close()
  }
})

test("空会话列表的成功快照也会记录为可用缓存", async () => {
  const database = new AccountDatabase(":memory:")
  try {
    assert.equal(database.hasConversationSnapshot(), false)
    const manager = new ConversationManager(database, { get: async () => ({ conversations: [] }) } as never, "user", "User", () => undefined)
    await manager.refreshSnapshot()
    assert.equal(database.hasConversationSnapshot(), true)
    assert.equal(database.listConversations().length, 0)
  } finally { database.close() }
})

for (const remove of [false, true]) {
  test(remove ? "群权限撤销后丢弃迟到消息补追" : "正常群资料对账不会中断消息补追", async () => {
    const database = new AccountDatabase(":memory:")
    let release!: () => void
    let started!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const requested = new Promise<void>((resolve) => { started = resolve })
    const group = { id: "chat", type: "group", name: "Chat", created_at: "2026-01-01T00:00:00Z", last_message_seq: 1 }
    try {
      const manager = new ConversationManager(database, { get: async (url: string) => {
        if (url === "/api/client/conversations") return { conversations: [group] }
        started()
        await blocked
        return {
          messages: [{ id: "m1", conversation_id: "chat", seq: 1, created_at: "2026-01-01T00:00:00Z", sender: { id: "user", type: "user" }, body: { type: "text", content: "hello" } }],
          page: { has_more_before: false, has_more_after: false },
        }
      } } as never, "user", "User", () => undefined)
      const work = manager.refresh()
      await requested
      if (remove) manager.removeEntity("chat")
      else manager.applyEntity({ ...group, name: "Renamed" }, 1)
      release()
      await work
      assert.equal(database.getMessageSyncSeq("chat"), remove ? 0 : 1)
      assert.equal(database.listMessages("chat", "user", 20).length, remove ? 0 : 1)
    } finally { release(); database.close() }
  })
}

test("移除后重新加入会话不复用旧请求，旧完成也不清除新请求", async () => {
  const database = new AccountDatabase(":memory:")
  let releaseOld!: () => void
  let releaseNew!: () => void
  const old = new Promise<void>((resolve) => { releaseOld = resolve })
  const fresh = new Promise<void>((resolve) => { releaseNew = resolve })
  let seq = 1
  let calls = 0
  try {
    const manager = new ConversationManager(database, { get: async (url: string) => {
      if (url === "/api/client/conversations") return { conversations: [{ id: "chat", type: "group", name: "Chat", created_at: "2026-01-01T00:00:00Z", last_message_seq: seq }] }
      const version = ++calls
      await (version === 1 ? old : fresh)
      return {
        messages: [{ id: `m${version}`, conversation_id: "chat", seq: version, created_at: "2026-01-01T00:00:00Z", sender: { id: "user", type: "user" }, body: { type: "text", content: "hello" } }],
        page: { has_more_before: false, has_more_after: false },
      }
    } } as never, "user", "User", () => undefined)
    await manager.refreshSnapshot()
    const oldOpen = manager.ensureLatestOnOpen("chat")
    manager.removeEntity("chat")
    seq = 2
    await manager.refreshSnapshot()
    const newOpen = manager.ensureLatestOnOpen("chat")
    assert.equal(calls, 2)
    releaseOld()
    await oldOpen
    const joined = manager.ensureLatestOnOpen("chat")
    assert.equal(calls, 2)
    releaseNew()
    await Promise.all([newOpen, joined])
    assert.deepEqual(database.listMessages("chat", "user", 20).map((value) => value.seq), [2])
  } finally { releaseOld(); releaseNew(); database.close() }
})

test("desktop stores messages and sync cursor together and never rewinds the cursor", () => {
  const database = new AccountDatabase(":memory:")
  try {
    database.upsertCurrentConversations([
      {
        id: "conversation",
        type: "direct",
        name: "conversation",
        memberCount: 2,
        avatar: "",
        avatarType: "user",
        avatarId: "conversation",
        createdAt: "2026-01-01T00:00:00Z",
        lastMessageAt: null,
        lastMessageSummary: "",
        pinned: false,
        notificationMuted: false,
        isBuiltinAssistant: false,
        unreadCount: 0,
        payload: {},
      } as never,
    ])
    assert.equal(database.getMessageSyncSeq("conversation"), 0)
    database.commitSyncedMessages("conversation", [message("conversation", 12) as never], 12)
    assert.equal(database.getMessageSyncSeq("conversation"), 12)
    database.commitSyncedMessages("conversation", [message("conversation", 11) as never], 11)
    assert.equal(database.getMessageSyncSeq("conversation"), 12)
    assert.throws(() =>
      database.commitSyncedMessages("missing", [message("missing", 50) as never], 50),
    )
    assert.equal(database.getMessageSyncSeq("missing"), 0)
  } finally {
    database.close()
  }
})

const meetingConversationId = "11111111-1111-4111-8111-111111111111"
const meetingSessionId = "22222222-2222-4222-8222-222222222222"
function meetingRow(ended: boolean) {
  return {
    id: "33333333-3333-4333-8333-333333333333", conversation_id: meetingConversationId,
    seq: 1, created_at: "2026-12-01T10:00:00Z", sender: { id: "user", type: "user" },
    body: { type: "card", title: "视频会议", description: ended ? "已结束" : "已发起", url: `/meetings/${meetingSessionId}`,
      rtc: { session_id: meetingSessionId, kind: "meeting", media_mode: "video", purpose: ended ? "session_ended" : "meeting_started", version: ended ? 2 : 1, ...(ended ? { duration_seconds: 125 } : {}) } },
  }
}
function cacheMeetingConversation(database: InstanceType<typeof AccountDatabase>, lastMessageSeq = 20) {
  database.upsertCurrentConversations([{
    id: meetingConversationId, type: "group", name: "Meetings", avatar: "", avatarType: "group", avatarId: meetingConversationId,
    memberCount: 2, createdAt: "2026-12-01T10:00:00Z", lastMessageAt: "2026-12-01T11:00:00Z",
    lastMessageSummary: "later", lastMessageSeq, lastReadSeq: 20, unreadCount: 0,
    pinned: false, notificationMuted: false, isBuiltinAssistant: false, payload: {},
  } as never])
}

test("deployed desktop reconnect replays an old meeting card despite unchanged message sequence, and retries before committing the cursor", async () => {
  const { parseMessage } = await import("../src/main/account/conversation-parser.ts")
  const database = new AccountDatabase(":memory:")
  try {
    cacheMeetingConversation(database)
    database.commitSyncedMessages(meetingConversationId, [parseMessage(meetingRow(false), meetingConversationId), message(meetingConversationId, 20) as never], 20)
    const paths: string[] = []
    let fail = true
    const client = {
      get: async (path: string) => {
        paths.push(path)
        assert.ok(path.startsWith("/api/client/v2/sync/state?"), path)
        return { conversations: [{ id: meetingConversationId, last_event_seq: 4 }] }
      },
      post: async (path: string, body: any) => {
        paths.push(path)
        if (path.endsWith("/events")) {
          assert.equal(body.conversations[0].after_seq, 0)
          return { conversations: [{ id: meetingConversationId, events: [{ seq: 4, message_seq: 1, type: "message.updated" }], next_seq: 4, through_seq: 4 }] }
        }
        assert.deepEqual(body.conversations[0].seqs, [1])
        if (fail) throw new Error("disconnected")
        return { conversations: [{ id: meetingConversationId, messages: [meetingRow(true)] }] }
      },
    }
    const manager = new ConversationManager(database, client as never, "user", "User", () => {})
    await assert.rejects(manager.synchronizeMessages(database.listConversations()), /disconnected/)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 0)
    fail = false
    await manager.synchronizeMessages(database.listConversations())
    const cached = database.listMessages(meetingConversationId, "user")
    assert.equal(cached.length, 2)
    assert.equal((cached[0].body as any).rtc.purpose, "session_ended")
    assert.equal((cached[0].body as any).rtc.duration_seconds, 125)
    assert.equal(database.getMessageSyncSeq(meetingConversationId), 20)
    assert.equal(database.listConversations()[0].unreadCount, 0)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 4)
    const posts = paths.filter((path) => path.endsWith("events")).length
    const reopenedManager = new ConversationManager(database, client as never, "user", "User", () => {})
    await reopenedManager.synchronizeMessages(database.listConversations())
    assert.equal(paths.filter((path) => path.endsWith("events")).length, posts)
  } finally { database.close() }
})

test("desktop replay preserves continuous history when automatic catch-up skips a large gap", async () => {
  const { parseMessage } = await import("../src/main/account/conversation-parser.ts")
  const database = new AccountDatabase(":memory:")
  try {
    cacheMeetingConversation(database, 1000)
    const started = { ...meetingRow(false), seq: 500 }
    database.commitSyncedMessages(meetingConversationId, [
      parseMessage(started, meetingConversationId),
      ...Array.from({ length: 19 }, (_, i) => message(meetingConversationId, 501 + i) as never),
    ], 519)
    const snapshots = [
      { ...meetingRow(true), seq: 500 },
      { ...meetingRow(true), id: "uncached-card", seq: 900 },
      { ...meetingRow(true), id: "uncached-text", seq: 100, body: { type: "text", content: "old" } },
    ]
    const client = {
      get: async (path: string) => {
        assert.ok(path.startsWith("/api/client/v2/sync/state?"), path)
        return { conversations: [{ id: meetingConversationId, last_event_seq: 3 }] }
      },
      post: async (path: string) => path.endsWith("/events")
        ? { conversations: [{ id: meetingConversationId, events: snapshots.map((row, i) => ({ seq: i + 1, message_seq: row.seq })), next_seq: 3, through_seq: 3 }] }
        : { conversations: [{ id: meetingConversationId, messages: snapshots }] },
    }
    const manager = new ConversationManager(database, client as never, "user", "User", () => {})
    await manager.synchronizeMessages(database.listConversations())
    const expected = Array.from({ length: 20 }, (_, i) => 500 + i)
    assert.deepEqual(database.listMessages(meetingConversationId, "user").map((row) => row.seq), expected)
    const displayed = manager.listMessages(meetingConversationId, 20)
    assert.deepEqual(displayed.map((row) => row.seq), expected)
    assert.equal((displayed[0].body as any).rtc.purpose, "session_ended")
    assert.equal(database.getMessageSyncSeq(meetingConversationId), 519)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 3)
    database.commitMessageUpdates(meetingConversationId, [parseMessage(snapshots[1], meetingConversationId)], [], 4)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 4)
    assert.equal(database.hasMessage(meetingConversationId, "uncached-card"), false)
  } finally { database.close() }
})

test("desktop replay preserves an uncached ended card while its older history page is in flight", async () => {
  const { parseMessage } = await import("../src/main/account/conversation-parser.ts")
  const directory = mkdtempSync(join(tmpdir(), "magicchat-replay-"))
  const file = join(directory, "account.db")
  let database = new AccountDatabase(file)
  try {
    cacheMeetingConversation(database, 1000)
    database.commitSyncedMessages(meetingConversationId, Array.from({ length: 20 }, (_, i) => message(meetingConversationId, 500 + i)).filter((row) => row.seq !== 510) as never, 519)
    database.upsertMessages([parseMessage({ ...meetingRow(false), id: "cached-meeting", seq: 510 }, meetingConversationId)])
    const started = { ...meetingRow(false), seq: 490 }
    const ended = { ...meetingRow(true), seq: 490 }
    let finish!: (value: unknown) => void
    let requested!: () => void
    const historyRequested = new Promise<void>((resolve) => { requested = resolve })
    const delayedPage = new Promise((resolve) => { finish = resolve })
    let eventRequests = 0
    const client = {
      get: async (path: string) => {
        if (path.includes("/messages?")) { requested(); return delayedPage }
        assert.ok(path.startsWith("/api/client/v2/sync/state?"))
        return { conversations: [{ id: meetingConversationId, last_event_seq: 4 }] }
      },
      post: async (path: string) => {
        if (path.endsWith("/events")) {
          eventRequests++
          return { conversations: [{ id: meetingConversationId, events: [{ seq: 4, message_seq: 490 }], next_seq: 4, through_seq: 4 }] }
        }
        return { conversations: [{ id: meetingConversationId, messages: [ended] }] }
      },
    }
    const manager = new ConversationManager(database, client as never, "user", "User", () => {})
    const history = manager.loadBeforeMessages(meetingConversationId, 500, 20)
    await historyRequested
    await manager.synchronizeMessages(database.listConversations())
    assert.equal(database.getMessageEventSeq(meetingConversationId), 4)
    assert.equal(database.hasMessage(meetingConversationId, started.id), false)
    assert.equal(manager.listMessages(meetingConversationId, 20).length, 20)
    finish({ messages: [started], page: { has_more_before: true, has_more_after: true } })
    const result = await history
    assert.equal((result.messages[0].body as any).rtc.purpose, "session_ended")
    assert.equal((result.messages[0].body as any).rtc.duration_seconds, 125)
    await manager.synchronizeMessages(database.listConversations())
    assert.equal(eventRequests, 1)

    // The watermark is durable even before the history row is ever inserted.
    const unseen = { ...ended, id: "unseen", seq: 100 }
    database.commitMessageUpdates(meetingConversationId, [parseMessage(unseen, meetingConversationId)], [], 5)
    database.close()
    database = new AccountDatabase(file)
    assert.equal(database.hasMessage(meetingConversationId, unseen.id), false)
    database.upsertMessages([parseMessage({ ...started, id: unseen.id, seq: 100 }, meetingConversationId)])
    const cached = database.listMessages(meetingConversationId, "user").find((row) => row.seq === 100)!
    assert.equal((cached.body as any).rtc.version, 2)
    assert.equal((cached.body as any).rtc.purpose, "session_ended")
  } finally { database.close(); rmSync(directory, { recursive: true, force: true }) }
})

test("desktop commits replay watermarks atomically and keeps their newest revision", async () => {
  const { parseMessage } = await import("../src/main/account/conversation-parser.ts")
  const directory = mkdtempSync(join(tmpdir(), "magicchat-watermark-"))
  const file = join(directory, "account.db")
  const database = new AccountDatabase(file)
  const inspect = new DatabaseSync(file)
  try {
    cacheMeetingConversation(database)
    inspect.exec(
      "CREATE TRIGGER reject_event_cursor BEFORE INSERT ON metadata WHEN NEW.key LIKE 'message_events:%' BEGIN SELECT RAISE(ABORT, 'disk full'); END;"
    )
    assert.throws(() => database.commitMessageUpdates(meetingConversationId, [parseMessage(meetingRow(true), meetingConversationId)], [], 1), /disk full/)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 0)
    assert.equal(inspect.prepare("SELECT COUNT(*) AS count FROM message_update_watermarks").get()!.count, 0)
    inspect.exec("DROP TRIGGER reject_event_cursor")
    const newest = meetingRow(true)
    newest.body.rtc.version = 4
    database.commitMessageUpdates(meetingConversationId, [parseMessage(newest, meetingConversationId)], [], 2)
    database.commitMessageUpdates(meetingConversationId, [parseMessage(meetingRow(true), meetingConversationId)], [], 3)
    database.upsertMessages([parseMessage(meetingRow(false), meetingConversationId)])
    assert.equal((database.listMessages(meetingConversationId, "user")[0].body as any).rtc.version, 4)
    assert.equal(database.getMessageEventSeq(meetingConversationId), 3)
    database.commitMessageUpdates(meetingConversationId, [], [1], 4)
    assert.equal(inspect.prepare("SELECT COUNT(*) AS count FROM message_update_watermarks").get()!.count, 0)
    database.commitMessageUpdates(meetingConversationId, [parseMessage(newest, meetingConversationId)], [], 5)
    database.removeConversationTree(meetingConversationId)
    assert.equal(inspect.prepare("SELECT COUNT(*) AS count FROM message_update_watermarks").get()!.count, 0)
  } finally { inspect.close(); database.close(); rmSync(directory, { recursive: true, force: true }) }
})

test("deployed desktop repository rejects delayed started bodies and terminal regressions while accepting newer card versions", async () => {
  const { parseMessage } = await import("../src/main/account/conversation-parser.ts")
  const database = new AccountDatabase(":memory:")
  try {
    cacheMeetingConversation(database)
    database.upsertMessages([parseMessage(meetingRow(true), meetingConversationId)])
    for (const version of [1, 3]) {
      const stale = meetingRow(false)
      stale.body.rtc.version = version
      database.upsertMessages([parseMessage(stale, meetingConversationId)])
      assert.equal((database.listMessages(meetingConversationId, "user")[0].body as any).rtc.purpose, "session_ended")
    }
    const revised = meetingRow(true)
    revised.body.rtc.version = 4
    database.upsertMessages([parseMessage(revised, meetingConversationId)])
    assert.equal((database.listMessages(meetingConversationId, "user")[0].body as any).rtc.version, 4)
    database.upsertMessages([parseMessage({ ...revised, revoked_at: "2026-12-01T12:00:00Z" }, meetingConversationId)])
    database.upsertMessages([parseMessage(meetingRow(false), meetingConversationId)])
    assert.equal(database.listMessages(meetingConversationId, "user")[0].body.type, "revoked")
  } finally { database.close() }
})
