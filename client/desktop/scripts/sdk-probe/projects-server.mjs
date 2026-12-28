// 由 SDK 的 Go 内存夹具启动。只使用合成账号、进程内临时凭据和本轮专用目录。
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAccountManager } from "../../../sdk/dist/hosts/desktop.js"
import { projectRoute, projectTransport } from "../../src/main/business/project-api.ts"
import { createProjects } from "../../src/main/business/projects.ts"

const [serverUrl] = process.argv.slice(2)
assert.match(serverUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
const directory = mkdtempSync(join(tmpdir(), "desktop-project-test-"))
const vault = new Map()
const manager = createAccountManager({
  directory,
  applicationRoute: projectRoute,
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const id = randomUUID()
      vault.set(id, value)
      return Buffer.from(id)
    },
    decryptString(key) {
      return vault.get(key.toString())
    },
  },
})
async function open(name) {
  const { client, account } = await manager.login({
    serverUrl,
    serverId: "test",
    email: "sdk-" + name + "@example.test",
    password: "test-password",
  })
  const signal = new AbortController().signal
  const session = {
    client,
    userId: account.userId,
    serverUrl,
    signal,
    check() {
      assert.equal(manager.current()?.client, client)
    },
  }
  const dispatch = projectTransport((input) =>
    manager.requestApplicationJSON(client, input, signal),
  )
  const service = createProjects({ session, dispatch }, {}, () => {})
  const page = await service.list()
  assert.ok(Array.isArray(page.projects))
  return { service, dispatch, client, projectId: page.personalProject.id }
}
try {
  const a = await open("owner")
  const input = { projectId: a.projectId, targetId: "owner" }
  const tasks = a.service.tasks
  await assert.rejects(a.client.request({ method: "GET", path: "/projects" }), {
    code: "request_not_allowed",
  })
  const task = a.service.remember(
    await tasks.create({ ...input, title: "联调任务", labels: ["开发", "A&B"] }),
  )
  assert.equal(task.projectId, a.projectId)
  const page = await tasks.list({ ...input, keyword: "联调", labels: ["开发", "A&B"], limit: 10 })
  assert.ok(page.items.some((row) => row.id === task.id))
  const target = { ...input, taskId: task.id }
  assert.equal((await tasks.update({ ...target, title: "联调任务已更新" })).title, "联调任务已更新")
  assert.equal((await tasks.get(target)).id, task.id)
  const verify = a.service.allowed(a.projectId, task.id)
  assert.equal(await tasks.delete(target), task.id)
  assert.throws(verify, { code: "forbidden" })
  assert.throws(() => a.service.allowed(a.projectId, task.id), { code: "forbidden" })
  assert.deepEqual(await a.client.messages.pending(), [])
  const b = await open("peer")
  assert.notEqual(b.projectId, a.projectId)
  await assert.rejects(a.dispatch({ method: "GET", path: "/projects" }), { code: "closed" })
  await assert.rejects(b.dispatch({ method: "GET", path: "/projects/" + a.projectId }), (e) =>
    ["forbidden", "not_found"].includes(e.code),
  )
  console.log(
    "通过：Desktop 应用层个人项目隔离、任务创建、标签筛选、详情、更新与删除；换号后旧传输失效。",
  )
} finally {
  await manager.close()
  vault.clear()
  rmSync(directory, { recursive: true, force: true })
}
