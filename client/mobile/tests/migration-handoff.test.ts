import assert from "node:assert/strict"
import test from "node:test"
import { DatabaseSync } from "node:sqlite"
import { openHandoffJournal } from "../scripts/migration/handoff-journal.ts"
import { accountOwner, handoffAccount, type HandoffStage } from "../scripts/migration/account-handoff.ts"

const identity = {
  key: "a".repeat(64),
  serverId: "server",
  serverUrl: "https://mock1.invalid",
  userId: "00000000-0000-4000-8000-000000000001",
}

test("进度库拒绝旧写者、跳步、源快照变化与丢失的目标库", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    let source = "c".repeat(64)
    const open = await openHandoffJournal(
      {
        exec: async (sql) => db.exec(sql),
        first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
        changes: async (sql, ...args) => Number(db.prepare(sql).run(...args).changes),
      },
      source,
      async () => source,
    )
    const first = await open(identity.key, false),
      second = await open(identity.key, false)
    await first.advance("legacy", "freezing")
    await assert.rejects(second.advance("legacy", "freezing"), /冲突/)
    await assert.rejects(first.advance("freezing", "sdk"), /冲突/)
    await first.advance("freezing", "building")
    await first.advance("building", "rebuilt")
    await assert.rejects(open(identity.key, false), /丢失/)
    const resumed = await open(identity.key, true)
    source = "d".repeat(64)
    await assert.rejects(resumed.advance("rebuilt", "verified"), /快照已变化/)
    assert.equal(resumed.stage, "rebuilt")
  } finally {
    db.close()
  }
})

test("冻结先于旧请求排空；确认前双方无写权限，中断后复核不再重建也不自动回旧", async () => {
  let stage: HandoffStage = "legacy"
  let builds = 0,
    checks = 0
  const drain = Promise.withResolvers<void>()
  const progress = {
    accountKey: identity.key,
    get stage() {
      return stage
    },
    advance(from: HandoffStage, to: HandoffStage) {
      assert.equal(from, stage)
      stage = to
    },
  }
  const flow = {
    identity,
    revalidate: async () => identity,
    progress,
    drainLegacy: () => drain.promise,
    async rebuild() {
      assert.equal(accountOwner(stage), null)
      builds++
    },
    async verify() {
      checks++
      return true
    },
    async confirm() {
      return false
    },
  }
  const first = handoffAccount(flow)
  assert.equal(accountOwner(stage), null)
  assert.equal(builds, 0)
  drain.resolve()
  await assert.rejects(first, /交接未确认/)
  assert.equal(accountOwner(stage), null)
  await handoffAccount({ ...flow, confirm: async () => true })
  assert.equal(accountOwner(stage), "sdk")
  assert.equal(builds, 1)
  assert.equal(checks, 2)
})

test("交接仅提交给原快照账号，最终复核不能只检查邮箱、用户或最近账号", async () => {
  let commits = 0
  const flow = {
    identity,
    progress: {
      accountKey: identity.key,
      stage: "verified" as const,
      async advance() {
        commits++
      },
    },
    async drainLegacy() {},
    async rebuild() {
      assert.fail()
    },
    async verify() {
      return true
    },
    async confirm() {
      return true
    },
    async revalidate() {
      return identity
    },
  }
  for (const field of ["key", "serverId", "serverUrl", "userId"]) {
    await assert.rejects(
      handoffAccount({ ...flow, revalidate: async () => ({ ...identity, [field]: "other" }) }),
      /身份已变化/,
    )
  }
  await assert.rejects(
    handoffAccount({ ...flow, progress: { ...flow.progress, accountKey: "b".repeat(64) } }),
    /身份无效/,
  )
  await assert.rejects(
    handoffAccount({
      ...flow,
      progress: {
        ...flow.progress,
        async advance() {
          throw Error("落盘失败")
        },
      },
    }),
    /落盘失败/,
  )
  assert.equal(commits, 0)
})
