import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { QueryClient } from "@tanstack/react-query"
import * as Events from "../src/data/messages/message-events.ts"
import { DATABASE_SCHEMA_SQL } from "../src/data/database/schema.ts"
import { createAutomaticMessageSynchronizer } from "../src/data/messages/automatic-message-sync.ts"
import { createMessageManager } from "../src/data/messages/message-manager-core.ts"
import { normalizeClientMessage } from "../src/data/messages/message-normalizer.ts"
import * as Reactions from "../src/domain/messages/message-reactions.ts"
import * as Choices from "../src/domain/messages/message-choices.ts"
import { replayMessageUpdates } from "../../shared/message-update-replay.ts"

const target = { id: "server", url: "https://example.test", userId: "user" }
const id = "11111111-1111-4111-8111-111111111111"
const sid = "22222222-2222-4222-8222-222222222222"
function raw(ended: boolean) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    conversation_id: id,
    seq: 1,
    sender: { type: "user", id: "user", name: "Host" },
    created_at: "2026-12-01T10:00:00Z",
    body: {
      type: "card",
      title: "视频会议",
      description: ended ? "已结束" : "已发起",
      url: `/meetings/${sid}`,
      rtc: {
        session_id: sid,
        purpose: ended ? "session_ended" : "meeting_started",
        version: ended ? 2 : 1,
        kind: "meeting",
        media_mode: "video",
        ...(ended ? { duration_seconds: 125 } : {}),
      },
    },
  }
}
function load(path: string, dependencies: Record<string, unknown>) {
  const exports: any = {}
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(code, {
    exports,
    require: (name: string) => {
      assert.ok(name in dependencies, name)
      return dependencies[name]
    },
  })
  return exports
}
function fixture(t: any, snapshots = [raw(true)], fetchBefore?: (before: number, limit: number) => Promise<any>) {
  const database = new DatabaseSync(":memory:")
  database.exec(DATABASE_SCHEMA_SQL)
  let serial: Promise<unknown> = Promise.resolve()
  t.after(async () => {
    await serial
    database.close()
  })
  let failCommit = false
  const db = {
    getFirst: async (sql: string, ...args: any[]) => database.prepare(sql).get(...args),
    getAll: async (sql: string, ...args: any[]) => database.prepare(sql).all(...args),
    run: async (sql: string, ...args: any[]) => {
      if (failCommit && sql.startsWith("INSERT INTO message_event_sync"))
        throw new Error("disk full")
      return database.prepare(sql).run(...args)
    },
  }
  const service = {
    read: (_name: string, fn: any) => serial.then(() => fn(db)),
    maintenance: async () => {},
    write: (_name: string, fn: any) => {
      const work = serial.then(() => fn(db))
      serial = work.catch(() => undefined)
      return work
    },
    transaction: (_name: string, fn: any) => {
      const work = serial.then(async () => {
        database.exec("BEGIN IMMEDIATE")
        try {
          const result = await fn(db)
          database.exec("COMMIT")
          return result
        } catch (error) {
          database.exec("ROLLBACK")
          throw error
        }
      })
      serial = work.catch(() => undefined)
      return work
    },
  }
  const store = load("../src/data/messages/message-cache-store.ts", {
    "@/data/database/database-service": {
      databaseService: service,
      isDatabasePersistenceAvailable: true,
    },
    "@/data/server-key": { createServerKey: (target: any) => target.url },
    "@/data/messages/message-tombstones": {
      applyChoiceMessageTombstone: (_target: any, message: any) => message,
    },
    "@/domain/messages/message-choices": Choices,
    "@/domain/messages/message-reactions": Reactions,
  })
  const changes: any[] = []
  const beforeRequests: number[] = []
  const manager = createMessageManager({
    ...store,
    ...Reactions,
    ...Choices,
    repository: {
      persistMessages: store.persistRealtimeMessages,
      readLatestLocal: store.readLatestCachedMessages,
      readBeforeLocal: store.readCachedMessagesBefore,
      readSyncStateLocal: store.getMessageSyncState,
      persistBefore: store.persistBeforeHttpPage,
      fetchBeforeRemote: async (_target: any, _id: string, before: number, limit: number) => {
        beforeRequests.push(before)
        return fetchBefore ? fetchBefore(before, limit) : historyPage(before - limit, before - 1)
      },
    },
    api: {},
    events: {
      publishAllMessageCacheCleared: () => {},
      publishConversationMessagesChanged: (actual: any, id: string, event: any) => {
        changes.push({ id, ...event })
        Events.publishConversationMessagesChanged(actual, id, event)
      },
    },
    telemetry: {
      reportMessageCacheError: (error: unknown) => {
        throw error
      },
    },
    createMessageTombstoneStore: () => ({
      applyChoiceMessageTombstone: (_target: any, message: any) => message,
    }),
  } as any)
  let unavailable = false
  const requests: string[] = []
  const updates = load("../src/data/messages/message-update-sync.ts", {
    "@/core/server-target": {},
    "@/data/protected-api-client": {
      createProtectedApiClient: (actual: any) => {
        assert.equal(actual, target)
        return {
          request: async (path: string, options: any) => {
            requests.push(path)
            if (path.includes("/state?")) return { conversations: [{ id, last_event_seq: 4 }] }
            if (path.endsWith("/events")) {
              const after = JSON.parse(options.body).conversations[0].after_seq
              assert.equal(after, 0)
              return {
                conversations: [
                  {
                    id,
                    events: snapshots.map((message, index) => ({ seq: index + 1, type: "message.updated", message_seq: message.seq })),
                    next_seq: 4,
                    through_seq: 4,
                  },
                ],
              }
            }
            assert.deepEqual(JSON.parse(options.body), { conversations: [{ id, seqs: snapshots.map((message) => message.seq) }] })
            if (unavailable) throw new Error("disconnected")
            return { conversations: [{ id, messages: snapshots }] }
          },
        }
      },
    },
    "@/data/messages/message-normalizer": { normalizeClientMessage },
    "@/data/messages/message-cache-store": store,
    "@/data/messages/message-manager": { messageManager: manager },
    "../../../../shared/message-update-replay": { replayMessageUpdates },
    "@/data/server-key": {
      createAuthenticatedScopeKey: (value: any) => [value.id, value.url, value.userId],
    },
  })
  const wiring = load("../src/data/messages/client-message-sync.ts", {
    "@/data/api-client": { isUnauthorizedError: () => false },
    "@/data/conversations": {
      conversationManager: {
        refreshSnapshot: async () => ({ snapshot: [{ id, lastMessageSeq: 20, unreadCount: 0 }] }),
      },
    },
    "@/data/messages": { messageManager: manager },
    "@/data/messages/automatic-message-sync": { createAutomaticMessageSynchronizer },
    "@/data/messages/message-update-sync": updates,
  })
  return {
    store,
    manager,
    changes,
    requests,
    database,
    wiring,
    updates,
    beforeRequests,
    failNetwork: (value: boolean) => {
      unavailable = value
    },
    failCommit: (value: boolean) => {
      failCommit = value
    },
  }
}
const page = (messages: any[]) => ({
  messages,
  page: { hasMoreAfter: false, hasMoreBefore: false, limit: 20, newestSeq: 20, oldestSeq: 1 },
})
function historyPage(first: number, last: number) {
  const messages = Array.from({ length: last - first + 1 }, (_, index) => {
    const seq = first + index
    return normalizeClientMessage({ ...raw(false), id: `message-${seq}`, seq })
  })
  return {
    messages,
    page: { hasMoreAfter: false, hasMoreBefore: true, limit: messages.length, newestSeq: last, oldestSeq: first },
  }
}

function loadedQuery(t: any, pages: any[]) {
  const client = new QueryClient()
  const key = ["messages", target.id, target.url, target.userId, id]
  client.setQueryData(key, { pages, pageParams: pages.map((_, i) => i === 0 ? null : 2) })
  const cache = load("../src/data/messages/message-query-cache.ts", {
    "@/diagnostics/mobile-perf": { recordMobilePerf: () => {} },
    "@/data/messages/message-events": Events,
    "@/data/messages/message-manager": {},
    "@/data/messages/short-lived-read-cache": {},
    "@/data/query": { queryKeys: { conversationMessages: () => key } },
    "@/domain/messages/message-choices": Choices,
    "@/domain/messages/message-reactions": Reactions,
  })
  const unsubscribe = Events.subscribeConversationMessages(target, id, (event) =>
    cache.applyConversationMessagesChangedEvent(client, target, id, event))
  t.after(() => { unsubscribe(); client.clear() })
  return () => client.getQueryData<any>(key)
}

test("mobile replay updates cached cards without inserting sparse snapshots or skipping history pages", async (t) => {
  const snapshots = [100, 500, 900].map((seq) => ({ ...raw(true), id: `message-${seq}`, seq }))
  const f = fixture(t, snapshots)
  await f.store.persistLatestHttpPage(target, id, historyPage(500, 519))
  await f.manager.readLatestPage(target, id, 20)
  const state = await f.store.getMessageSyncState(target, id)
  const query = loadedQuery(t, [historyPage(500, 519)])
  f.changes.length = 0

  await f.updates.synchronizeMeetingCardUpdates(target, [id])

  assert.equal(await f.store.readMessageEventCursor(target, id), 4)
  assert.deepEqual(await f.store.getMessageSyncState(target, id), state)
  assert.deepEqual(await f.store.readCachedMessagesBefore(target, id, 500, 20), [])
  const persisted = await f.store.readLatestCachedMessages(target, id, 100)
  assert.equal(persisted.length, 20)
  assert.equal(persisted.find((message: any) => message.seq === 500).body.rtc.purpose, "session_ended")
  const runtime = await f.manager.readLatestPage(target, id, 100)
  assert.deepEqual(runtime.messages.map((message: any) => message.seq), Array.from({ length: 20 }, (_, i) => 519 - i))
  assert.equal(f.changes[0].type, "update-existing")
  assert.deepEqual(query().pages[0].messages.map((message: any) => message.seq), historyPage(500, 519).messages.map((message) => message.seq))
  assert.deepEqual(query().pages[0].page, historyPage(500, 519).page)
  assert.equal(query().pages[0].messages[0].body.rtc.purpose, "session_ended")
  const stats = f.database.prepare("SELECT message_count FROM message_cache_stats").get()
  assert.equal(stats?.message_count, 20)

  const older = await f.manager.loadMessagePage(target, id, { beforeSeq: 500, limit: 20 })
  assert.deepEqual(Array.from(older.messages, (message: any) => message.seq), historyPage(480, 499).messages.map((message) => message.seq))
  assert.equal(older.page.oldestSeq, 480)
  const next = await f.manager.loadMessagePage(target, id, { beforeSeq: older.page.oldestSeq, limit: 20 })
  assert.equal(next.page.oldestSeq, 460)
  assert.deepEqual(f.beforeRequests, [500, 480])
  await f.updates.synchronizeMeetingCardUpdates(target, [id])
  assert.equal(f.requests.filter((path) => path.endsWith("/events")).length, 1)
})

test("replay updates loaded query cards after runtime eviction without reintroducing sparse runtime history", async (t) => {
  const snapshots = [1, 3001, 9000].map((seq) => ({ ...raw(true), id: `message-${seq}`, seq }))
  const f = fixture(t, snapshots)
  await f.manager.writeMessages(target, historyPage(1, 1).messages)
  const pages = [historyPage(2982, 3001), historyPage(1, 1)]
  const query = loadedQuery(t, pages)
  await f.manager.writeMessages(target, historyPage(2, 3001).messages)
  const before = await f.manager.readLatestPage(target, id, 4000)
  assert.equal(before.messages.length, 3000)
  assert.equal(before.messages.some((message: any) => message.seq === 1), false)
  f.changes.length = 0

  await f.updates.synchronizeMeetingCardUpdates(target, [id])

  assert.equal(await f.store.readMessageEventCursor(target, id), 4)
  const updated = query()
  assert.equal(updated.pages[1].messages[0].body.rtc.purpose, "session_ended")
  assert.equal(updated.pages[1].messages[0].body.rtc.duration_seconds, 125)
  assert.equal(updated.pages[0].messages.find((message: any) => message.seq === 3001).body.rtc.purpose, "session_ended")
  assert.deepEqual(updated.pages.map((p: any) => p.page), pages.map((p) => p.page))
  assert.deepEqual(updated.pageParams, [null, 2])
  assert.equal(updated.pages.flatMap((p: any) => p.messages).length, 21)
  const after = await f.manager.readLatestPage(target, id, 4000)
  assert.equal(after.messages.length, 3000)
  assert.equal(after.messages.some((message: any) => message.seq === 1 || message.seq === 9000), false)
})

test("deployed mobile reconnect updates an older cached card with unchanged message sequence, persists cursor and notifies the UI", async (t) => {
  const f = fixture(t)
  const started = normalizeClientMessage(raw(false))
  await f.store.persistLatestHttpPage(target, id, page([started]))
  await f.manager.writeMessages(target, [started])
  const round = f.wiring.createClientMessageSyncRound(target)
  f.failNetwork(true)
  await assert.rejects(round(), /disconnected/)
  assert.equal(await f.store.readMessageEventCursor(target, id), 0)
  f.failNetwork(false)
  await round()
  const cached = await f.store.readLatestCachedMessages(target, id, 20)
  assert.equal(cached.length, 1)
  assert.equal(cached[0].body.rtc.purpose, "session_ended")
  assert.equal(cached[0].body.rtc.duration_seconds, 125)
  assert.equal((await f.store.getMessageSyncState(target, id)).httpSyncedThroughSeq, 20)
  assert.equal(await f.store.readMessageEventCursor(target, id), 4)
  assert.ok(f.changes.some((event) => event.messages?.[0]?.body.rtc?.purpose === "session_ended"))
  const posts = f.requests.filter((path) => path.endsWith("/events")).length
  await f.wiring.createClientMessageSyncRound(target)()
  assert.equal(f.requests.filter((path) => path.endsWith("/events")).length, posts)
  assert.equal(await f.store.readMessageEventCursor({ ...target, userId: "another" }, id), 0)
})

test("mobile SQLite protects ended cards from delayed HTTP pages and commits update bodies with their cursor atomically", async (t) => {
  const f = fixture(t)
  const started = normalizeClientMessage(raw(false)),
    ended = normalizeClientMessage(raw(true))
  await f.store.persistLatestHttpPage(target, id, page([started]))
  f.failCommit(true)
  await assert.rejects(f.store.persistMessageEventPage(target, id, [ended], [], 4), /disk full/)
  assert.equal(await f.store.readMessageEventCursor(target, id), 0)
  assert.equal(
    (await f.store.readLatestCachedMessages(target, id, 20))[0].body.rtc.purpose,
    "meeting_started",
  )
  f.failCommit(false)
  await f.store.persistMessageEventPage(target, id, [ended], [], 4)
  await f.store.persistLatestHttpPage(target, id, page([{ ...started, reactionVersion: 5 }]))
  const cached = (await f.store.readLatestCachedMessages(target, id, 20))[0]
  assert.equal(cached.body.rtc.purpose, "session_ended")
  assert.equal(cached.reactionVersion, 5)
  assert.equal(Reactions.preserveNewerMessageState(ended, started).body, ended.body)
})

test("mobile retains unloaded replay versions across delayed history responses and cache reloads", async (t) => {
  const snapshots = [490, 500].map((seq) => ({ ...raw(true), id: `message-${seq}`, seq }))
  let finish!: (value: any) => void
  let requested!: () => void
  const started = new Promise<void>((resolve) => { requested = resolve })
  const pending = new Promise((resolve) => { finish = resolve })
  const f = fixture(t, snapshots, async () => { requested(); return pending })
  await f.store.persistLatestHttpPage(target, id, historyPage(500, 519))
  await f.manager.readLatestPage(target, id, 20)
  const history = f.manager.loadMessagePage(target, id, { beforeSeq: 500, limit: 20 })
  await started
  await f.updates.synchronizeMeetingCardUpdates(target, [id])
  assert.equal(await f.store.readMessageEventCursor(target, id), 4)
  assert.deepEqual(await f.store.readCachedMessagesBefore(target, id, 500, 20), [])
  finish(historyPage(480, 499))
  const result = await history
  const card = result.messages.find((message: any) => message.seq === 490)
  assert.equal(card.body.rtc.purpose, "session_ended")
  assert.equal(card.body.rtc.duration_seconds, 125)
  assert.equal(result.page.oldestSeq, 480)
  const persisted = await f.store.readCachedMessagesBefore(target, id, 500, 20)
  assert.equal(persisted.find((message: any) => message.seq === 490).body.rtc.version, 2)
  await f.store.persistBeforeHttpPage(target, id, 500, historyPage(480, 499))
  assert.equal((await f.store.protectMessageVersions(target, historyPage(490, 490).messages))[0].body.rtc.purpose, "session_ended")
  f.failCommit(true)
  await assert.rejects(f.store.persistMessageEventPage(target, id, [normalizeClientMessage({ ...raw(true), id: "uncached", seq: 100 })], [], 5), /disk full/)
  assert.equal(f.database.prepare("SELECT COUNT(*) AS n FROM message_update_watermarks WHERE message_id='uncached'").get()?.n, 0)
  assert.equal(await f.store.readMessageEventCursor(target, id), 4)
})
