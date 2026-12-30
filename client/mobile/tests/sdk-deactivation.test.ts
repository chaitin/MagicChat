import assert from "node:assert/strict"
import { test } from "node:test"
import type { SDKSession } from "../src/adapters/sdk/contracts.ts"
import { deactivationActions } from "../src/application/session/deactivation.ts"

const email = "fixture@example.test"
function fixture() {
  const events: unknown[] = []
  const cancel = new AbortController()
  const result = Promise.withResolvers<unknown>()
  const session = {
    account: { key: "a", userId: "user", serverUrl: "https://example.test", serverId: "test" },
    client: {
      account: {
        async getMe() {
          return { id: "user", email }
        },
      },
      async request(args: { path: string }) {
        events.push(args)
        return args.path.endsWith("/code")
          ? { expires_in_seconds: 300, retry_after_seconds: 60 }
          : result.promise
      },
    },
  } as unknown as SDKSession
  let active: SDKSession | null = session
  const owner = {
    current: () => active,
    async remove(key: string) {
      events.push("移除" + key)
      active = null
    },
    async close() {
      events.push("关闭")
      active = null
    },
  }
  const api = deactivationActions(owner, session, cancel.signal)
  return {
    api,
    events,
    result,
    cancel,
    owner,
    replace: () => {
      active = { ...session, client: { ...session.client } }
    },
    disable: async () => {
      events.push("关闭自动恢复")
    },
  }
}
test("注销只发无正文验证码请求及一次八位确认，确认成功后仅移除当前本机登录", async () => {
  const { api, events, result, disable } = fixture()
  assert.equal(await api.requestCode(email), 60)
  result.resolve({})
  await api.submit(email, "01234567", disable)
  assert.deepEqual(events, [
    { method: "POST", path: "/me/deactivation/code" },
    "关闭自动恢复",
    { method: "POST", path: "/me/deactivation", body: { code: "01234567" } },
    "移除a",
  ])
})
test("邮箱、实例改变或取消后不提交；注销回执不能移除同账号新实例", async () => {
  const { api, events, result, disable, replace } = fixture()
  await assert.rejects(api.requestCode("other@example.test"))
  await assert.rejects(api.submit(email, "12345x78", disable))
  assert.equal(events.length, 0)
  const pending = api.submit(email, "01234567", disable)
  await new Promise((resolve) => setImmediate(resolve))
  replace()
  result.resolve({})
  await pending
  await assert.rejects(api.submit(email, "01234567", disable))
  assert.equal(events.length, 2)
  const cancelled = fixture()
  cancelled.cancel.abort()
  await assert.rejects(cancelled.api.requestCode(email))
  assert.equal(cancelled.events.length, 0)
})
test("注销优先依据执行证据，失效或回执丢失不能按旧错误码再次提交", async () => {
  for (const [error, keep] of [
    [{ code: "network", execution: "not_started", recovery: "retry" }, true],
    [{ code: "forbidden", execution: "rejected", recovery: "none" }, true],
    [{ code: "invalid_code", execution: "unknown", recovery: "reconcile" }, false],
    [{ code: "unauthorized", execution: "unknown", recovery: "reauthenticate" }, false],
  ] as const) {
    const { api, events, result, disable, owner } = fixture()
    const pending = api.submit(email, "00000000", disable)
    await new Promise((resolve) => setImmediate(resolve))
    result.reject({ ...error, outcome: "unknown" })
    await assert.rejects(pending, keep ? { code: error.code } : /deactivation_uncertain/)
    assert.equal(!!owner.current(), keep)
    assert.equal(events.length, keep ? 2 : 3)
    if (!keep) assert.equal(events.at(-1), "关闭")
  }
})
test("验证码错误不退出，结果未知只关闭连接，绝不重发或自动切换", async () => {
  for (const code of ["invalid_code", "network"]) {
    const { api, events, result, disable, owner } = fixture()
    const pending = api.submit(email, "00000000", disable)
    await new Promise((resolve) => setImmediate(resolve))
    result.reject({ code })
    await assert.rejects(pending)
    assert.equal(!!owner.current(), code === "invalid_code")
    assert.equal(events.length, code === "invalid_code" ? 2 : 3)
    if (code === "network") assert.equal(events.at(-1), "关闭")
  }
})
