import assert from "node:assert/strict"
import test from "node:test"
import { accountFailure } from "../src/main/sdk/owner.ts"
import { createWriteBarrier, isWrite } from "../src/main/sdk/ipc-writes.ts"
import { ACCOUNT_DATA_CHANNELS as data } from "../src/shared/account-data.ts"
import { WRITE_CHANNELS as chat } from "../src/shared/sdk-compose.ts"
import { OFFICE } from "../src/shared/sdk-office.ts"

function gate() {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  return { pending, release }
}

test("退出先拒绝新业务，交接末次编辑，跨窗写入全部完成前不能关闭 SDK", async () => {
  const writes = createWriteBarrier(),
    tasks = gate(),
    profile = gate()
  const order: string[] = []
  const previous = writes.run(data.addProjectTaskComment, {}, async () => {
    await tasks.pending
    order.push("评论")
  })
  const avatar = writes.run(data.uploadProfileAvatar, {}, async () => {
    await profile.pending
    order.push("头像")
  })
  writes.freeze()
  await assert.rejects(
    writes.run(data.createProjectTask, {}, async () => order.push("晚到创建")),
    { code: "closed" },
  )
  await writes.run(chat.edit, {}, async () => order.push("末次编辑"))
  const close = writes.drain().then((ok) => {
    assert.ok(ok)
    order.push("关闭")
  })
  await assert.rejects(
    writes.run(chat.edit, {}, async () => order.push("新编辑")),
    { code: "closed" },
  )
  tasks.release()
  await previous
  assert.deepEqual(order, ["末次编辑", "评论"])
  profile.release()
  await Promise.all([avatar, close])
  assert.deepEqual(order, ["末次编辑", "评论", "头像", "关闭"])
})
test("退出时有失败回执仍等待其他任务，不重放写入", async () => {
  const writes = createWriteBarrier(),
    file = gate()
  let attempts = 0
  const first = writes.run(data.sendRichMessage, {}, async () => {
    attempts++
    throw { outcome: "unknown" }
  })
  const second = writes.run(data.uploadProjectTaskImage, {}, async () => file.pending)
  writes.freeze()
  await assert.rejects(first)
  const close = writes.drain()
  file.release()
  await second
  assert.equal(await close, false)
  assert.equal(attempts, 1)
})
test("SDK 的 unknown 不掩盖明确拒绝或普通读取错误；只有不确定的写命令进入核对", () => {
  for (const code of ["forbidden", "not_found", "conversation_unavailable", "unauthorized"]) {
    for (const write of [true, false])
      assert.equal(accountFailure({ code, outcome: "unknown" }, write).code, code)
  }
  const network = { code: "network", outcome: "unknown" }
  assert.equal(accountFailure(network, isWrite(data.getProjectTask, {})).code, "network")
  assert.equal(accountFailure(network, isWrite(data.createProjectTask, {})).code, "unconfirmed")
  assert.equal(accountFailure(network, isWrite(OFFICE.secret, { rotate: false })).code, "network")
  assert.equal(
    accountFailure(network, isWrite(OFFICE.secret, { rotate: true })).code,
    "unconfirmed",
  )
  assert.equal(accountFailure({ ...network, outcome: "not_started" }, true).code, "network")
})
test("SDK 写入按新证据分类，普通读取与旧业务错误保留原语义", () => {
  const raw = { code: "network", outcome: "unknown" }
  for (const execution of ["not_started", "rejected"])
    assert.equal(accountFailure({ ...raw, execution }, true).code, "network")
  for (const recovery of ["reconcile", "retry_with_same_key", "reauthenticate"]) {
    const error = { code: "forbidden", execution: "unknown", recovery }
    assert.equal(accountFailure(error, true).code, "unconfirmed")
    assert.equal(accountFailure(error, false).code, "forbidden")
  }
})
