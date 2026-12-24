import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { withFixture } from "./fixture.mjs"

// 使用 Node 预检和 Android 原地升级演练的同一组样本，构造旧版本私有文件布局。
const crate = resolve("modules/magicchat-sdk/android/preflight")
const sdk = resolve("../sdk")
const java = resolve("scripts/migration/LegacyPreflight.java")
const env = {
  ...process.env,
  PATH: sdk + "/.build/rust/bin:" + process.env.PATH,
  CARGO_HOME: sdk + "/.build/cargo",
  CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || join(crate, "target"),
}
for (const cmd of ["test", "build"])
  execFileSync("cargo", [cmd, "--offline", "--release", "--locked"], { cwd: crate, env, stdio: "inherit" })

await withFixture((source, root) => {
  const data = join(root, "synthetic-only"),
    store = join(data, "databases/RKStorage")
  const db = join(data, "files/SQLite/magicchat-messages-v1.db")
  execFileSync("javac", ["--release", "11", "-encoding", "UTF-8", "-d", root, java])
  function inspect() {
    const files = () =>
      readdirSync(data, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => {
          const path = join(f.parentPath, f.name)
          return [path, createHash("sha256").update(readFileSync(path)).digest("hex")]
        })
        .sort()
    const before = files()
    const raw = execFileSync(
      "java",
      [
        "-Djava.library.path=" + join(env.CARGO_TARGET_DIR, "release"),
        "-cp",
        root,
        "cloud.baizhi.sdk.LegacyPreflight",
      ],
      { cwd: root, encoding: "utf8" },
    )
    assert.deepEqual(files(), before)
    assert.doesNotMatch(raw, /mock|account_v2|00000000|synthetic-only|仅旧版|不得返回/)
    return JSON.parse(raw)
  }
  mkdirSync(dirname(store), { recursive: true })
  assert.equal(inspect().code, "missing_or_invalid")
  const index = new DatabaseSync(store)
  index.exec(
    "PRAGMA user_version=1; CREATE TABLE catalystLocalStorage(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  )
  const set = index.prepare("INSERT INTO catalystLocalStorage VALUES(?,?)")
  set.run("@magicchat/account-index/v2", source.accountIndex)
  set.run("@magicchat/resource-cache/v1", JSON.stringify(source.cacheIndex))
  set.run("@magicchat/servers/v1", JSON.stringify({ customServers: source.servers }))
  set.run("unrelated", "不得返回")
  index.close()
  mkdirSync(dirname(db), { recursive: true })
  copyFileSync(source.database, db)
  for (const [name, bytes] of Object.entries(source.files)) {
    const path = join(data, "cache/magicchat-resources-v1", name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
  }
  const result = inspect()
  assert.equal(result.status, "inspected")
  assert.equal(result.summary.accounts, 3)
  assert.deepEqual(result.summary.messages, {
    unmatched: 1,
    removed: 1,
    invalid: 1,
    revoked: 0,
    outside: 1,
    candidates: 10,
  })
  assert.deepEqual(result.summary.attachments, {
    missing: 1,
    invalid: 1,
    unreferenced: 1,
    shared: 1,
    candidates: 2,
    candidateBytes: 8,
  })
  const writer = new DatabaseSync(db)
  writer.exec("PRAGMA user_version=4")
  writer.close()
  assert.equal(inspect().code, "unsupported_version")
  writeFileSync(store + "-journal", "模拟未提交写入")
  assert.equal(inspect().code, "journal_present")
  console.log(
    "原生预检通过：3 个合成账号，14 条消息，6 项附件；缺库、未知版本和未合并日志均阻断，原文件逐字节未变。",
  )
})
