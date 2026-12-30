import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { mock } from "node:test"
import { accountKey, normalizeTarget, runEngine } from "../../../sdk/dist/hosts/runtime.js"
import { openNodeDatabase } from "../../../sdk/dist/hosts/desktop/database.js"
import { nodeFiles } from "../../../sdk/dist/hosts/desktop/files.js"
import { createMigrationClient } from "../../../sdk/dist/typescript/index.js"
import { mockService } from "./mock-service.mjs"

const wasm = readFileSync(new URL("../../../sdk/dist/core.wasm", import.meta.url))

// JS 宿主键只用于临时库，不能作为 Android 原生账号键。网络和 Socket 全部在进程内截断。
export async function sandbox(root, account, fault, candidates, now) {
  const target = normalizeTarget(account.target)
  const key = await accountKey(target)
  const service = mockService(target, fault)
  const selected = candidates.filter(
    (f) => f.account === account && service.available(f.messages[0].file.fileId, now),
  )
  async function open(online, work) {
    const client = await createMigrationClient({
      ...target,
      online,
      host: async (_, receive) => {
        const db = openNodeDatabase(root, key)
        try {
          const files = await nodeFiles(root, key)
          const engine = await runEngine(wasm, { ...service, device: "android", db, files }, receive)
          return { post: engine.input, close: engine.close }
        } catch (error) {
          db.close()
          throw error
        }
      },
    })
    try {
      assert.equal((await client.start()).userId, target.userId)
      return await work(client)
    } finally {
      await client.close()
      assert.equal(service.rejected, 0, "发现非白名单请求")
    }
  }
  async function rebuild() {
    await open(true, async (client) => {
      const ids = [...new Set(account.messages.map((m) => m.room))]
      const report = await client.sync({ conversationIds: ids })
      if (report.failed.length) throw Error("同步未完成")
      for (const conversationId of ids) {
        if (!(await client.conversations.get(conversationId))) continue
        await client.messages.list({ conversationId, refresh: true, limit: 100 })
      }
      // 仅在独立 CLI 中替换对象下载，禁止真实请求，旧文件从不作为下载源。
      const endpoint = mock.method(globalThis, "fetch", service.fetchObject.bind(service))
      try {
        for (const { messages, sizeBytes } of selected) {
          for (const ref of messages) {
            const m = await client.messages.get(ref.id)
            if (
              !m ||
              m.revoked_at ||
              m.seq !== ref.seq ||
              m.conversationId !== ref.room ||
              m.body?.type !== ref.file.type ||
              m.body.file_id !== ref.file.fileId ||
              m.body.size_bytes !== sizeBytes
            )
              continue
            const restored = await client.cacheAttachment({
              conversationId: ref.room,
              messageId: ref.id,
              fileId: ref.file.fileId,
            })
            assert.equal(restored.sizeBytes, sizeBytes)
            break
          }
        }
      } finally {
        endpoint.mock.restore()
      }
    })
  }
  // 关掉引擎后用同一账号离线重开。必须核对消息身份和撤回状态，不能靠 sync.completed 或条数放行。
  async function verify() {
    return open(false, async (client) => {
      const page = await client.messages.list({
        conversationId: service.state.id,
        localOnly: true,
        limit: 100,
      })
      const actual = page.messages
      assert.deepEqual(
        actual.map((m) => m.id),
        service.records.map((m) => m.id),
      )
      const usage = await client.storage.getUsage()
      assert.equal(usage.history.count, actual.length)
      for (const [i, expected] of service.records.entries()) {
        const row = actual[i]
        assert.equal(row.seq, expected.seq)
        assert.equal(row.conversationId, expected.conversation_id)
        if (expected.revoked_at) {
          assert.ok(row.revoked_at && !row.body)
        } else assert.deepEqual(row.body, expected.body)
      }
      const visible = new Map()
      let revoked = 0,
        denied = 0
      for (const m of account.messages) {
        const row = await client.messages.get(m.id)
        if (!row) {
          denied++
          continue
        }
        if (row.conversationId !== m.room || row.seq !== m.seq) throw Error("消息身份冲突")
        if (row.revoked_at) revoked++
        else visible.set(m.id, row)
      }
      const recovered = Object.values(usage.attachments).reduce((n, item) => n + item.count, 0)
      assert.equal(recovered, selected.length)
      for (const { messages } of selected) {
        const path = join(root, key, "attachments", messages[0].file.fileId)
        assert.ok(readFileSync(path).equals(service.object), "附件内容来源不匹配")
      }
      return { visible, revoked, denied, total: actual.length, recovered }
    })
  }
  // 新开一次受控实例做最终 /me 校验，不从离线结果推断会话仍然有效。
  const revalidate = () => open(true, async () => ({ ...target, key }))
  return { key, rebuild, verify, revalidate, available: service.available }
}
