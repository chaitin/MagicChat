import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { accountOwner, handoffAccount } from "./account-handoff.ts"
import { openHandoffJournal } from "./handoff-journal.ts"
import { sourceDigest, withFixture } from "./fixture.mjs"
import { mockService } from "./mock-service.mjs"
import { preflight } from "./preflight.mjs"
import { sandbox } from "./sandbox.mjs"

// 日志独立于两种业务库。这里只恢复可重复执行的读操作，不持有凭据，也不代表正式接管。
async function runPass(source, root, fault) {
  const { accounts, candidates, report } = preflight(source)
  const snapshot = sourceDigest(source)
  const lock = new DatabaseSync(join(root, "handoff.lock"))
  try {
    // 仅持有独立锁库。旧库和 SDK 业务库不持有跨阶段事务，异常退出由 SQLite 释放锁。
    lock.exec("BEGIN EXCLUSIVE")
    const log = new DatabaseSync(join(root, "progress.db"))
    try {
      const progressFor = await openHandoffJournal(
        {
          exec: async (sql) => log.exec(sql),
          first: async (sql, ...args) => log.prepare(sql).get(...args) ?? null,
          changes: async (sql, ...args) => log.prepare(sql).run(...args).changes,
        },
        snapshot,
        async () => sourceDigest(source),
      )
      const readStage = log.prepare("SELECT stage FROM progress WHERE account=?")
      const result = {
        已核验账号: 0,
        本轮重建账号: 0,
        旧消息可见: 0,
        已撤回: 0,
        无权或不可见: 0,
        新库已确认行数: 0,
        附件引用可核验: 0,
        已恢复并验证的附件: 0,
        附件不可取回: 0,
        附件引用失效: 0,
      }
      for (const account of accounts) {
        const scenario = account.active ? fault : undefined
        const { key, rebuild, verify, revalidate, available } = await sandbox(
          root,
          account,
          scenario,
          candidates,
          source.now,
        )
        const progress = await progressFor(key, existsSync(join(root, key, "client.db")))
        const { visible, revoked, denied, total, recovered } = await handoffAccount({
          identity: { ...account.target, key },
          async revalidate() {
            const identity = await revalidate()
            return scenario === "changed-account" ? { ...identity, serverId: "other" } : identity
          },
          progress: {
            ...progress,
            async advance(from, to) {
              await progress.advance(from, to)
              if (scenario === "before-verify" && to === "rebuilt") throw Error("模拟复核前中断")
              if (scenario === "after-verify" && to === "verified") throw Error("模拟核验后中断")
            },
          },
          async drainLegacy() {
            assert.equal(accountOwner(readStage.get(key).stage), null)
            if (scenario === "legacy-busy") throw Error("旧任务未排空")
          },
          async rebuild() {
            assert.equal(accountOwner(readStage.get(key).stage), null)
            await rebuild()
            if (scenario === "before-receipt") throw Error("模拟新库落盘后中断")
            result.本轮重建账号++
          },
          verify,
          async confirm() {
            return scenario !== "unconfirmed"
          },
        })
        assert.equal(accountOwner(readStage.get(key).stage), "sdk")
        result.已恢复并验证的附件 += recovered
        for (const file of candidates) {
          if (file.account !== account) continue
          const live = file.messages.find((m) => {
            const body = visible.get(m.id)?.body
            return (
              body?.file_id === m.file.fileId &&
              body.type === m.file.type &&
              body.size_bytes === file.sizeBytes
            )
          })
          if (!live) result.附件引用失效++
          else if (!available(live.file.fileId, source.now)) result.附件不可取回++
          else result.附件引用可核验++
        }
        if (sourceDigest(source) !== snapshot) throw Error("预检快照已变化")
        result.已核验账号++
        result.旧消息可见 += visible.size
        result.已撤回 += revoked
        result.无权或不可见 += denied
        result.新库已确认行数 += total
      }
      return { 预检: report, 离线复核: result }
    } finally {
      log.close()
    }
  } finally {
    lock.close()
  }
}

export async function rehearse() {
  const baseline = await withFixture(async (source, root) => {
    const first = await runPass(source, root)
    const replay = await runPass(source, root)
    assert.deepEqual(first.离线复核, {
      已核验账号: 3,
      本轮重建账号: 3,
      旧消息可见: 7,
      已撤回: 1,
      无权或不可见: 2,
      新库已确认行数: 10,
      附件引用可核验: 1,
      已恢复并验证的附件: 1,
      附件不可取回: 1,
      附件引用失效: 0,
    })
    assert.deepEqual(replay.离线复核, { ...first.离线复核, 本轮重建账号: 0 })
    const service = mockService(preflight(source).accounts[0].target)
    await assert.rejects(service.request({ method: "GET", path: "/v2/sync/state?limit=50" }), /禁止业务写入/)
    await service.request({ method: "GET", path: "/me" })
    for (const path of ["/auth/logout", "/conversations/sample/messages", "/conversations/sample/read"]) {
      await assert.rejects(service.request({ method: "POST", path }), /禁止业务写入/)
    }
    assert.throws(() => service.sendSocket(), /禁止业务写入/)
    assert.equal(service.rejected, 5)
    return first
  })
  const cases = [
    ["legacy-busy", /旧任务未排空/, 3, "旧任务未排空"],
    ["unconfirmed", /交接未确认/, 2, "交接未确认"],
    ["changed-account", /交接身份已变化/, 2, "确认后服务器变化"],
    ["identity", { code: "account_mismatch" }, 3, "身份不符"],
    ["offline", /同步未完成/, 3, "校准断线"],
    ["lost-reference", { code: "attachment_unavailable" }, 3, "附件恢复前引用失效"],
    ["before-receipt", /新库落盘后中断/, 3, "新库落盘后断点未记"],
    ["before-verify", /复核前中断/, 2, "离线复核前中断"],
    ["after-verify", /核验后中断/, 2, "账号核验后中断"],
  ]
  for (const [fault, expected, rebuilds] of cases) {
    await withFixture(async (source, root) => {
      await assert.rejects(runPass(source, root, fault), expected)
      assert.deepEqual(preflight(source).report, baseline.预检)
      const index = JSON.parse(source.accountIndex)
      index.revision++
      const changed = { ...source, accountIndex: JSON.stringify(index) }
      await assert.rejects(runPass(changed, root), /预检快照已变化/)
      const resumed = await runPass(source, root)
      assert.deepEqual(resumed.离线复核, { ...baseline.离线复核, 本轮重建账号: rebuilds })
    })
  }
  return {
    ...baseline,
    完成后重复执行新增重建: 0,
    写操作拦截自检: "通过",
    快照变化阻断: "通过",
    中断后复核通过: cases.map((c) => c[3]),
  }
}
