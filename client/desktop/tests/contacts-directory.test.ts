import assert from "node:assert/strict"
import test from "node:test"
import type { DesktopContactDirectory } from "../src/shared/account-data.ts"
import type { AuthResult } from "../src/shared/auth.ts"
import {
  observeContactDirectory,
  type DirectorySnapshot,
} from "../src/renderer/features/contacts/contact-directory.ts"

type Result = AuthResult<DesktopContactDirectory>
const empty: DesktopContactDirectory = { users: [], groups: [], apps: [] }
function book(name: string): DesktopContactDirectory {
  return {
    ...empty,
    groups: [
      {
        id: "g",
        name,
        avatarId: "g",
        avatarType: "group",
        joined: true,
        memberCount: 2,
        visibility: "private",
      },
    ],
  }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
function fixture(targetId = "a") {
  const requests: { type: string; resolve: (result: Result) => void; reject: () => void }[] = []
  const states: DirectorySnapshot[] = []
  let notify!: (target: string) => void
  let contacts!: (target: string) => void
  let stopped = 0
  function request(type: string, target: string) {
    assert.equal(target, targetId)
    return new Promise<Result>((resolve, reject) => {
      requests.push({ type, resolve, reject })
    })
  }
  const source = observeContactDirectory(
    targetId,
    {
      getContacts: (target) => request("本地", target),
      refreshContacts: (target) => request("刷新", target),
      onChanged(fn) {
        contacts = (target) =>
          fn({ targetId: target, revision: 1, domains: ["contacts"], conversationIds: [] })
        return () => {
          stopped++
        }
      },
    },
    {
      onChanged(fn) {
        notify = (target) => fn({ targetId: target })
        return () => {
          stopped++
        }
      },
    },
    (value) => states.push(value),
  )
  return {
    source,
    requests,
    states,
    current: () => states.at(-1)!,
    notify,
    contacts,
    stopped: () => stopped,
    order: () => requests.map((r) => r.type),
  }
}

test("切到通讯录时预读还未完成，先交付本地名单再联网；快速重进合并在途刷新", async () => {
  const f = fixture()
  const cached = book("原名称")
  const updated = book("新名称")
  f.source.refresh()
  f.source.refresh()
  assert.deepEqual(f.order(), ["本地"])
  assert.equal(f.current().directory, undefined)
  f.requests[0].resolve({ ok: true, data: cached })
  await tick()
  assert.equal(f.current().directory, cached)
  assert.equal(f.current().pending, true)
  f.source.refresh()
  f.requests[1].resolve({ ok: true, data: updated })
  await tick()
  assert.equal(f.current().directory, updated)
  assert.equal(f.current().pending, false)
  assert.deepEqual(f.order(), ["本地", "刷新"])
  f.source.refresh()
  assert.equal(f.current().directory, updated)
  f.source.close()
})

test("空名单是有效缓存，后台离线或 IPC 中断不清空已有名单", async () => {
  const f = fixture()
  f.requests[0].resolve({ ok: true, data: empty })
  await tick()
  f.source.refresh()
  assert.equal(f.current().directory, empty)
  f.requests[1].resolve({ ok: false, error: { code: "offline", message: "当前离线" } })
  await tick()
  assert.equal(f.current().pending, false)
  assert.equal(f.current().directory, empty)
  f.source.refresh()
  f.requests[2].reject()
  await tick()
  assert.equal(f.current().directory, empty)
  assert.equal(f.current().pending, false)
  f.source.close()
})

test("首次无缓存只在等待期间显示加载；失败后可重试，成功后不保留旧错误", async () => {
  const f = fixture()
  f.requests[0].resolve({
    ok: false,
    error: { code: "directory_not_ready", message: "本地未同步" },
  })
  await tick()
  f.source.refresh()
  assert.equal(f.current().directory, null)
  assert.equal(f.current().pending, true)
  assert.equal(f.current().error, undefined)
  f.requests[1].resolve({ ok: false, error: { code: "network", message: "无法连接" } })
  await tick()
  assert.equal(f.current().pending, false)
  assert.equal(f.current().error, "无法连接")
  f.source.refresh()
  const data = book("首次同步")
  f.requests[2].resolve({ ok: true, data })
  await tick()
  assert.equal(f.current().directory, data)
  assert.equal(f.current().error, undefined)
  f.source.close()
})

test("刷新过程中收到变更，仅重读最新本地名单，已删除的群不被迟到的旧响应恢复", async () => {
  const f = fixture()
  f.requests[0].resolve({ ok: true, data: book("本地群") })
  await tick()
  f.source.refresh()
  f.notify("a")
  f.contacts("a")
  const stale = book("已删除")
  f.requests[1].resolve({ ok: true, data: stale })
  await tick()
  assert.deepEqual(f.order(), ["本地", "刷新", "本地"])
  assert.ok(!f.states.some((s) => s.directory === stale))
  f.requests[2].resolve({ ok: true, data: empty })
  await tick()
  assert.equal(f.current().directory, empty)
  assert.equal(f.current().pending, false)
  f.source.close()
})

test("不同账号不共享快照，撤权清除缓存，退订后旧事件及在途响应均失效", async () => {
  const a = fixture(),
    b = fixture("b")
  a.contacts("b")
  b.notify("a")
  a.requests[0].resolve({ ok: true, data: book("甲") })
  b.requests[0].resolve({ ok: true, data: book("乙") })
  await tick()
  assert.deepEqual(a.order(), ["本地"])
  assert.deepEqual(b.order(), ["本地"])
  a.source.refresh()
  a.source.close()
  const count = a.states.length
  a.requests[1].resolve({ ok: true, data: book("旧账号的回执") })
  a.contacts("a")
  b.notify("b")
  b.requests[1].resolve({ ok: false, error: { code: "forbidden", message: "无权访问" } })
  await tick()
  assert.equal(a.states.length, count)
  assert.equal(a.stopped(), 2)
  assert.equal(b.states[0].directory?.groups[0].name, "乙")
  assert.equal(b.current().directory, null)
  b.source.close()
})
