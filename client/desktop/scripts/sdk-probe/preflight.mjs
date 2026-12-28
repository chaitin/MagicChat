import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { initializeAccountSchema } from "../../src/main/account/database/account-schema.ts"

// 仅处理已停机的显式快照，不枚举 appData，也不尝试恢复凭据。SQLite 伴随文件只允许出现在私有副本目录。
export function inspectSnapshot(file, kind) {
  const dir = mkdtempSync(join(tmpdir(), "jiying-preflight-"))
  let db
  try {
    const before = lstatSync(file)
    if (!before.isFile() || before.size === 0 || !["legacy", "sdk"].includes(kind)) throw Error()
    function clean() {
      return ["-wal", "-journal", "-shm"].every((ext) => !existsSync(file + ext))
    }
    if (!clean()) throw Error()
    const copy = join(dir, "snapshot.db")
    copyFileSync(file, copy)
    const after = lstatSync(file)
    if (
      !clean() ||
      !after.isFile() ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.ctimeMs !== after.ctimeMs
    )
      throw Error()
    db = new DatabaseSync(copy, { readOnly: true })
    db.exec("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF")
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Error()
    const count = (sql) => db.prepare("SELECT count(*) AS total FROM " + sql).get().total
    if (kind === "sdk" && db.prepare("PRAGMA user_version").get().user_version !== 7) throw Error()
    const queue =
      kind === "sdk"
        ? count("messages WHERE status<>0 OR status IS NULL")
        : count("messages WHERE delivery_status<>'' OR delivery_status IS NULL")
    const reads =
      kind === "sdk"
        ? count("conversations WHERE pending_read_seq IS NOT NULL")
        : count("pending_conversation_reads")
    const drafts = kind === "sdk" ? count("drafts") : null
    const reviews =
      kind === "sdk" ? count("drafts WHERE json_extract(data,'$.review') IS NOT NULL") : null
    return {
      kind,
      checked: true,
      queue,
      reads,
      drafts,
      reviews,
      hold: !!(queue || reads || drafts),
    }
  } catch {
    return { kind, checked: false, hold: true }
  } finally {
    db?.close()
    rmSync(dir, { force: true, recursive: true })
  }
}

export function verifyBeforeFallback(root, profile) {
  const sdk = join(profile, "sdk")
  const folders = readdirSync(sdk, { withFileTypes: true }).filter(
    (f) => f.isDirectory() && /^[a-f0-9]{64}$/.test(f.name),
  )
  assert.equal(folders.length, 1)
  const file = join(sdk, folders[0].name, "client.db")
  const old = join(root, "legacy-sample.sqlite")
  const legacy = new DatabaseSync(old)
  try {
    initializeAccountSchema(legacy)
    legacy.exec(
      "INSERT INTO conversations(id,type,name,avatar,last_message_summary,pinned,unread_count,payload_json) VALUES ('c','group','合成群','','',0,0,'{}');INSERT INTO pending_conversation_reads VALUES('c',2);INSERT INTO messages(conversation_id,id,seq,created_at,sender_id,sender_type,body_type,content,delivery_status,payload_json) VALUES ('c','m',0,'','u','user','text','','failed','{}')",
    )
    legacy.exec(
      "INSERT INTO messages(conversation_id,id,seq,created_at,sender_id,sender_type,body_type,content,delivery_status,payload_json) VALUES ('c','video',0,'','u','user','video','','sending','{}')",
    )
  } finally {
    legacy.close()
  }
  const bytes = readFileSync(file),
    untouched = readFileSync(old)
  const summary = inspectSnapshot(file, "sdk")
  assert.equal(summary.checked, true)
  assert.equal(summary.queue, 1)
  assert.equal(summary.drafts, 1)
  assert.equal(summary.hold, true)
  assert.deepEqual(inspectSnapshot(old, "legacy"), {
    kind: "legacy",
    checked: true,
    queue: 2,
    reads: 1,
    drafts: null,
    reviews: null,
    hold: true,
  })
  // 额外的未知回执样本只改测试副本；不写入演练中的收发库。
  const review = join(root, "review-sample.db")
  copyFileSync(file, review)
  const sample = new DatabaseSync(review)
  try {
    sample.exec("UPDATE drafts SET data=json_set(data,'$.review','media')")
  } finally {
    sample.close()
  }
  const held = inspectSnapshot(review, "sdk")
  assert.equal(held.reviews, 1)
  assert.equal(held.hold, true)
  writeFileSync(review + "-wal", "模拟未合并日志")
  assert.equal(inspectSnapshot(review, "sdk").checked, false)
  const broken = join(root, "damaged-sample.db")
  writeFileSync(broken, "合成损坏样本")
  assert.deepEqual(inspectSnapshot(broken, "sdk"), { kind: "sdk", checked: false, hold: true })
  console.log("通过：停机快照检出 SDK 待发和草稿、旧版失败消息和待报已读；异常快照阻止切换")
  return () => {
    assert.ok(bytes.equals(readFileSync(file)), "只读回退改动了收发数据库")
    assert.ok(untouched.equals(readFileSync(old)), "只读回退改动了旧版样本")
    assert.deepEqual(inspectSnapshot(file, "sdk"), summary)
  }
}
