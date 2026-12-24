import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createAccountRecord } from "./legacy-index.ts"
import { DATABASE_SCHEMA_SQL, DATABASE_VERSION } from "./legacy-schema.ts"
import { createServerKey } from "../../src/data/server-key.ts"
import { v1Hash } from "./resources.mjs"

export const uid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0")
const servers = [1, 2].map((i) => ({ id: "mock" + i, url: "https://mock" + i + ".invalid" }))
const now = "2026-12-22T00:00:00Z"

function seed(database) {
  const accounts = [1, 2, 1].map((n, i) => {
    const { id: serverId, url } = servers[i === 2 ? 1 : 0]
    return createAccountRecord({
      serverId,
      url,
      userId: uid(n),
      name: "演练同名账号",
      lastUsedAt: now,
      status: i === 1 ? "reauth-required" : "ready",
    })
  })
  const accountIndex = JSON.stringify({
    version: 2,
    revision: 9,
    activeAccountId: accounts[0].id,
    accounts,
    pendingCredentialCleanup: [],
  })
  const db = new DatabaseSync(database)
  try {
    assert.equal(DATABASE_VERSION, 7)
    db.exec(DATABASE_SCHEMA_SQL + "PRAGMA user_version=7;")
    const insert = db.prepare(
      "INSERT INTO cached_messages(server_key,user_id,conversation_id,message_id,seq,payload_json,created_at,cached_at) VALUES(?,?,?,?,?,?,?,0)",
    )
    const room = db.prepare(
      "INSERT OR IGNORE INTO cached_conversations(server_key,user_id,conversation_id,conversation_type,tombstone_at,observed_at,cached_at,payload_json) VALUES(?,?,?,'group',?,0,0,?)",
    )
    function put(
      account,
      seq,
      id,
      body = { type: "text", content: "仅旧版的正文" },
      cid = 100,
      createdAt = now,
    ) {
      const { userId, serverId, url } = accounts[account]
      const key = createServerKey({ id: serverId, url }),
        conversationId = uid(cid)
      const data = {
        conversationId,
        seq,
        id: uid(id),
        body,
        createdAt,
        clientMessageId: uid(id + 1000),
        sender: { id: userId, type: "user", name: "演练", avatar: "" },
        reactions: [],
        reactionVersion: 0,
      }
      room.run(key, userId, conversationId, cid === 101 ? 1 : null, JSON.stringify({ id: conversationId }))
      insert.run(key, userId, conversationId, uid(id), seq, body ? JSON.stringify(data) : "{", createdAt)
    }
    const file = (n) => ({ type: "file", fileId: uid(n), name: "演练.bin", sizeBytes: 4 })
    const video = { ...file(503), type: "video", contentType: "video/mp4" }
    put(0, 1, 201, undefined, 100, "2024-12-30T00:00:00Z")
    put(0, 2, 202, file(501), 100, "2025-12-31T23:59:59Z")
    put(0, 3, 203, file(502))
    put(0, 4, 204)
    put(0, 5, 205, video)
    put(0, 6, 206, video)
    put(0, 1, 211, undefined, 101)
    put(0, 1, 212, undefined, 102)
    put(0, 1, 213, null, 103)
    put(1, 3, 203, file(502))
    put(1, 8, 308)
    put(2, 1, 401)
    put(2, 2, 402, file(504))
    insert.run(createServerKey(servers[1]), uid(9), uid(100), uid(999), 1, "{}", now)
    // 有意写入错误的旧进度。如果沿用了它，重建会漏掉模拟服务端的新消息。
    db.prepare(
      "INSERT INTO message_sync_state(server_key,user_id,conversation_id,http_synced_through_seq,last_accessed_at) VALUES(?,?,?,999999,0)",
    ).run(createServerKey(servers[0]), uid(1), uid(100))
  } finally {
    db.close()
  }
  const cacheIndex = { version: 1, entries: {} },
    files = {}
  for (const n of [501, 502, 503, 504, 505, 506]) {
    const { id, url } = servers[n === 504 ? 1 : 0]
    const serverKey = v1Hash(id + "\n" + url)
    const identity = n === 503 ? "video:" + JSON.stringify([uid(1), uid(n)]) : "attachment:" + uid(n)
    const fileName = v1Hash(identity) + ".bin"
    cacheIndex.entries[serverKey + ":" + v1Hash(identity)] = {
      serverKey,
      identity,
      fileName,
      sizeBytes: 4,
      lastAccessedAt: 0,
    }
    if (n !== 506) files[serverKey + "/files/" + fileName] = Buffer.alloc(n === 504 ? 2 : 4, n % 256)
  }
  return { database, accountIndex, servers, now, freeBytes: 64 * 1024 * 1024, cacheIndex, files }
}

export function sourceDigest(source) {
  return createHash("sha256")
    .update(readFileSync(source.database))
    .update(JSON.stringify(source))
    .digest("hex")
}

export async function withFixture(run) {
  const root = mkdtempSync(join(tmpdir(), "magicchat-rehearsal-"))
  try {
    const source = seed(join(root, "magicchat-messages-v1.db"))
    const initial = sourceDigest(source)
    try {
      return await run(source, root)
    } finally {
      assert.ok(sourceDigest(source) === initial, "旧版样本被改写")
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
