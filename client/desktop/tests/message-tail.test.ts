import assert from "node:assert/strict"
import { test } from "node:test"
import { createMessageTail } from "../../shared/message-tail.ts"

const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
function fixture() {
  const stats = { local: 3, reads: 0, syncs: 0, online: true, sparse: false, delivered: 3 }
  const client = {
    state: { current: () => ({ lifecycle: "active", online: stats.online, connection: "ready" }) },
    messages: {
      async list(input: unknown) {
        assert.deepEqual(input, { conversationId: "room", limit: 20, localOnly: true })
        stats.reads++
        return {
          messages: [
            { sendStatus: "sent", seq: stats.local },
            { sendStatus: "pending", seq: 99 },
          ],
        }
      },
    },
    async sync(input: unknown) {
      assert.deepEqual(input, { conversationIds: ["room"] })
      stats.syncs++
      if (!stats.sparse) stats.local = 5
      return { failed: [] }
    },
  }
  const tail = createMessageTail(
    client,
    "room",
    () => 20,
    (page) => {
      stats.delivered = page.messages[0].seq
    },
  )
  return { stats, tail, client }
}

test("正常订阅先到不重读；连续摘要合并一次本地补读，不请求服务器", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const { stats, tail } = fixture()
  tail.update(4, 3)
  tail.update(4, 4)
  t.mock.timers.tick(500)
  assert.equal(stats.reads, 0)
  stats.local = 6
  tail.update(5, 4)
  tail.update(6, 4)
  t.mock.timers.tick(500)
  await drain()
  assert.equal(stats.reads, 1)
  assert.equal(stats.delivered, 6)
  assert.equal(stats.syncs, 0)
  tail.close()
})

test("本地未追上才定向同步，稀疏水位不循环，恢复信号合并", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const { stats, tail } = fixture()
  tail.update(5, 3)
  t.mock.timers.tick(500)
  await drain()
  assert.equal(stats.delivered, 5)
  assert.equal(stats.syncs, 1)
  stats.sparse = true
  tail.update(7, 5)
  t.mock.timers.tick(3000)
  await drain()
  tail.update(7, 5)
  t.mock.timers.tick(10000)
  await drain()
  assert.equal(stats.syncs, 2)
  tail.resume()
  tail.resume()
  t.mock.timers.tick(1)
  await drain()
  assert.equal(stats.syncs, 3)
  tail.close()
})

test("切换会话丢弃迟到结果，主动离线只允许本地检查", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const { stats, tail } = fixture()
  stats.online = false
  tail.update(4, 3)
  t.mock.timers.tick(500)
  await drain()
  assert.equal(stats.reads, 1)
  assert.equal(stats.syncs, 0)
  stats.local = 5
  tail.update(5, 3)
  t.mock.timers.tick(500)
  tail.close()
  await drain()
  assert.equal(stats.delivered, 3)
})
