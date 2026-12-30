import assert from "node:assert/strict"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { createAccountRecord } from "../scripts/migration/legacy-index.ts"
import { preflight, resolveAccounts, readLegacy } from "../scripts/migration/preflight.mjs"
import { withFixture } from "../scripts/migration/fixture.mjs"
import { preflightSummary } from "@/application/migration/preflight-summary"

const server = { id: "one", url: "https://mock1.invalid" }
const record = createAccountRecord({
  serverId: server.id,
  url: server.url,
  name: "同名",
  userId: "aaaaaaaa-1111-2222-3333-000000000001",
  lastUsedAt: "2026-12-01T00:00:00Z",
})
const index = { version: 2, revision: 2, accounts: [record], activeAccountId: record.id }

test("原生预检只展示已验证的汇总，未知值、路径和额外字段不进入页面", () => {
  const summary = {
    accounts: 3,
    reauth: 1,
    pendingCleanup: 0,
    fromYear: 2025,
    resourceIndexPresent: false,
    messages: { unmatched: 1, invalid: 1, removed: 1, outside: 1, revoked: 0, candidates: 10 },
    attachments: { shared: 0, invalid: 0, candidates: 0, missing: 0, unreferenced: 0 },
    extra: "不得展示",
  }
  const render = () => preflightSummary(JSON.stringify({ status: "inspected", summary }))
  assert.match(render(), /待在线核验 10 条/)
  assert.match(render(), /数量未知/)
  assert.doesNotMatch(render(), /不得展示/)
  summary.messages.invalid = -1
  assert.match(render(), /已停止/)
  assert.doesNotMatch(
    preflightSummary(JSON.stringify({ status: "blocked", code: "/data/不得展示" })),
    /不得展示/,
  )
  assert.match(preflightSummary(JSON.stringify({ status: "blocked", code: "journal_present" })), /未合并/)
})

test("预检不靠显示名猜测身份，拒绝改址、同址多 ID、调试身份和待清理冲突", () => {
  const raw = JSON.stringify(index)
  assert.equal(resolveAccounts(raw, [{ ...server, url: server.url + "/" }])[0].active, true)
  assert.throws(() => resolveAccounts(raw, [{ ...server, url: "https://mock2.invalid" }]), /不匹配/)
  assert.throws(() => resolveAccounts(raw, [server, { ...server, id: "two" }]), /映射冲突/)
  assert.throws(() => resolveAccounts(raw, [{ ...server, id: "sdk-debug:one" }]), /标识无效/)
  assert.throws(() => resolveAccounts(raw, [{ ...server, url: "http://mock1.invalid" }]), /不安全/)
  assert.throws(
    () => resolveAccounts(JSON.stringify({ ...index, pendingCredentialCleanup: [record.id] }), [server]),
    /未决清理/,
  )
  assert.throws(() => resolveAccounts("{", [server]), /索引无效/)
  const alias = createAccountRecord({ ...record, userId: record.userId.toUpperCase() })
  assert.throws(
    () => resolveAccounts(JSON.stringify({ ...index, accounts: [record, alias] }), [server]),
    /目标账号冲突/,
  )
})

test("旧库只读：同会话跨账号单独计数，不继承旧进度，按 UTC 自然年识别窗口外记录", async () => {
  await withFixture((source) => {
    readLegacy(source.database, (db) =>
      assert.throws(() => db.exec("UPDATE cached_messages SET seq=0"), /readonly/),
    )
    const { accounts, report } = preflight(source)
    assert.deepEqual(
      accounts.map((a) => a.messages.length),
      [6, 2, 2],
    )
    assert.deepEqual(report.消息, {
      待在线核验: 10,
      未匹配账号: 1,
      数据异常: 1,
      会话已移除或缺失: 1,
      在线窗口外: 1,
    })
    assert.deepEqual(report.附件, { 待在线核验: 2, 跨账号共享: 1, 长度不符: 1, 无有效引用: 1, 缺失: 1 })
    assert.equal(report.候选附件字节, 8)
    assert.throws(() => preflight({ ...source, freeBytes: 1 }), /空间不足/)
    assert.equal(report.需重新认证, 3)
    assert.doesNotMatch(JSON.stringify(accounts), /仅旧版的正文|clientMessageId|http_synced_through_seq/)
    assert.doesNotMatch(JSON.stringify(report), /mock|00000000-|旧版的正文|account_v2_|999999/)
    const after = preflight({ ...source, now: "2027-01-01T08:00:00+08:00" })
    assert.equal(after.report.消息.在线窗口外, 2)
    assert.equal(after.report.消息.待在线核验, 9)
  })
})

test("非 v7 库拒绝读取，不执行旧版清空缓存或升级脚本", async () => {
  await withFixture((source, root) => {
    for (const version of [3, 8]) {
      const database = join(root, "unsupported-" + version + ".db")
      const seed = new DatabaseSync(database)
      seed.exec(
        "CREATE TABLE cached_messages(seq INTEGER); INSERT INTO cached_messages VALUES(5); PRAGMA user_version=" +
          version,
      )
      seed.close()
      assert.throws(() => preflight({ ...source, database }), /版本未支持/)
      const check = new DatabaseSync(database, { readOnly: true })
      try {
        assert.equal(check.prepare("PRAGMA user_version").get()?.user_version, version)
        assert.equal(check.prepare("SELECT seq FROM cached_messages").get()?.seq, 5)
      } finally {
        check.close()
      }
    }
  })
})

test("视频切换归属和普通附件改服务器后，缓存均不能匹配原账号", async () => {
  await withFixture((source) => {
    const altered = structuredClone(source.cacheIndex)
    for (const entry of Object.values(altered.entries)) {
      if (entry.identity.startsWith("video:"))
        entry.identity = entry.identity.replace("000000000001", "000000000002")
      else entry.serverKey = "0000000000000000"
    }
    const check = preflight({ ...source, cacheIndex: altered })
    assert.equal(check.candidates.length, 0)
    assert.equal(check.report.附件.索引异常, 6)
  })
})
