import assert from "node:assert/strict"
import { test } from "node:test"
import { pendingPreviews, previewTargets } from "../src/features/conversation/history/pending-previews.ts"
import type { PendingMessage } from "../src/features/conversation/history/history.ts"

const tick = () => new Promise((resolve) => setImmediate(resolve))
test("连续离线图片只保留最近十二张，列表变化不重复解码窗口内的资源", async () => {
  const reads: number[] = [],
    releases: number[] = []
  let keys: number[] = []
  const loader = pendingPreviews(
    async (id) => {
      reads.push(id)
      return {
        localUri: String(id),
        async release() {
          releases.push(id)
        },
      }
    },
    async () => ({ release() {} }),
    (images) => {
      keys = [...images.keys()]
      assert.ok(keys.length <= 12)
    },
  )
  const targets = (max: number) =>
    previewTargets(
      Array.from({ length: max }, (_, i) => ({
        localId: max - i,
        message: { body: { type: i === 0 ? "text" : "image" } },
      })) as PendingMessage[],
    )
  loader.update(targets(20))
  loader.update(targets(20))
  await tick()
  assert.deepEqual(keys, Array.from(targets(20)))
  loader.update(targets(22))
  await tick()
  assert.equal(new Set(reads).size, 14)
  assert.equal(reads.length, 14)
  assert.deepEqual(new Set(keys), targets(22))
  assert.equal(releases.length, 14)
  loader.update(new Set())
  assert.deepEqual(keys, [])
  loader.close()
})

test("移出窗口和关页取消在途任务，迟到的位图和文件句柄均归还且不发布", async () => {
  const gate = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  let files = 0,
    images = 0
  const loader = pendingPreviews(
    async (id, signal) => {
      signals.push(signal)
      return {
        localUri: String(id),
        async release() {
          files++
        },
      }
    },
    async () => {
      await gate.promise
      return {
        release() {
          images++
        },
      }
    },
    () => assert.fail("不能发布过期图"),
  )
  loader.update(new Set([1, 2, 3]))
  await tick()
  loader.update(new Set([2, 3]))
  assert.equal(signals.length, 2)
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
  loader.close()
  gate.resolve()
  await tick()
  assert.equal(files, 2)
  assert.equal(images, 2)
})
