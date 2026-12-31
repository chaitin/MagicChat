import { test } from "node:test"
import assert from "node:assert/strict"
import { accountFailure, createAccountOwner } from "../src/main/sdk/owner.ts"
import type { ServerProfile } from "../src/shared/auth.ts"

const server: ServerProfile = {
  id: "test",
  name: "测试",
  url: "https://example.test",
  builtin: false,
}
function fixture(beforeLeave?: (id: string) => void | Promise<void>) {
  const account = (key: string) => ({
    key,
    serverId: server.id,
    serverUrl: server.url,
    userId: key,
    user: { id: key, name: key },
  })
  const entries = [account("A"), account("B")]
  const events: Array<(lifecycle: "expired" | "failed" | "closing") => void> = [],
    ended: string[] = [],
    restores: string[] = []
  let selected: string | null = null
  let active: ReturnType<typeof open> | null = null
  function open(key: string) {
    const current = () => ({ lifecycle: "active" })
    const client = {
      state: {
        current,
        subscribe(fn: (value: { lifecycle: string }) => void) {
          events.push((lifecycle) => {
            // 模拟托管 SDK 先收回实例再通知。保留旧回调，以覆盖在途的旧视图通知。
            if (active?.client === client) active = null
            fn({ lifecycle })
          })
          fn(current())
          return () => {}
        },
      },
    }
    return {
      account: account(key),
      client,
    }
  }
  function activate(key: string) {
    active = open(key)
    return active
  }
  const manager = {
    list: async () => entries,
    current: () => active,
    restore: async (key: string) => {
      restores.push(key)
      return activate(key)
    },
    switchTo: async (key: string) => activate(key),
    login: async () => activate("A"),
    close: async () => {
      active = null
    },
    logout: async () => {
      active = null
    },
  }
  const options = {
    beforeLeave,
    manager,
    servers: () => [server],
    ended: (id: string) => ended.push(id),
    recovery: {
      read: async () => selected,
      save: async (key: string | null) => {
        selected = key
      },
    },
    auth: () => ({
      getInfo: async () => ({
        passwordLoginEnabled: true,
        emailCodeLoginEnabled: true,
        thirdPartyProviders: [],
      }),
    }),
  }
  const owner = createAccountOwner(options as unknown as Parameters<typeof createAccountOwner>[0])
  return {
    owner,
    manager,
    events,
    ended,
    restores,
    entries,
    options,
    async login() {
      const form = await owner.connect(server)
      return owner.login({
        targetId: form.targetId,
        email: "a@example.test",
        method: "password",
        secret: "test",
      })
    },
  }
}

test("取消授权或关闭账号管理器会中止系统浏览器登录，不能接收迟到结果", async () => {
  for (const close of [false, true]) {
    const { options } = fixture()
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const owner = createAccountOwner({
      ...options,
      manager: {
        ...options.manager,
        loginWithThirdParty: async (
          _server: unknown,
          _key: string,
          _open: unknown,
          signal: AbortSignal,
        ) => {
          markStarted()
          await new Promise<void>((done) =>
            signal.addEventListener("abort", () => done(), { once: true }),
          )
          throw { code: "cancelled" }
        },
      },
      auth: () => ({
        getInfo: async () => ({ thirdPartyProviders: [{ key: "sso", name: "测试" }] }),
      }),
    } as unknown as Parameters<typeof createAccountOwner>[0])
    const { targetId } = await owner.connect(server)
    const stop = new AbortController()
    const job = owner.run(() =>
      owner.thirdParty(
        { targetId, providerKey: "sso" },
        () => async () => assert.fail(),
        stop.signal,
      ),
    )
    const rejected = assert.rejects(job, { code: "cancelled" })
    await started
    if (close) await owner.close()
    else stop.abort()
    await rejected
    await owner.close()
  }
})

test("验证码与第三方登录识别宿主固定错误，不透传路径、凭据或未知错误", async () => {
  const { options } = fixture()
  let reason: unknown
  const fail = async () => {
    throw reason
  }
  const owner = createAccountOwner({
    ...options,
    manager: { ...options.manager, login: fail, loginWithThirdParty: fail },
    auth: () => ({
      getInfo: async () => ({
        emailCodeLoginEnabled: true,
        thirdPartyProviders: [{ key: "demo", name: "测试" }],
      }),
    }),
  } as unknown as Parameters<typeof createAccountOwner>[0])
  const { targetId } = await owner.connect(server)
  const email = () =>
    owner.login({ targetId, method: "email-code", email: "a@example.test", secret: "00000000" })
  const thirdParty = () => owner.thirdParty({ targetId, providerKey: "demo" }, () => fail)
  for (const login of [email, thirdParty]) {
    for (const [error, message] of [
      [Error("account_busy"), /账号数据正在使用/],
      [Error("worker_failure"), /本机账号服务启动失败/],
      [{ code: "storage" }, /磁盘空间/],
      [{ code: "auth_failed", loginStage: "identity" }, /核实账号身份/],
      [{ code: "secure_storage_unavailable" }, /密钥环/],
      [Error("worker_failure: /private/test"), /登录未完成/],
    ] as const) {
      reason = error
      await assert.rejects(login(), (e) => {
        const problem = accountFailure(e)
        assert.match(problem.message, message)
        assert.doesNotMatch(problem.message, /private|00000000|example.test/)
        return true
      })
    }
  }
  reason = { code: "invalid_session", loginStage: "missing_session" }
  await assert.rejects(email(), { code: "invalid_session", message: /未返回桌面登录凭据/ })
  reason = { code: "unauthorized", loginStage: "request" }
  await assert.rejects(email(), { code: "unauthorized", message: /验证码/ })
  reason = { code: "rate_limited", retryAfterSeconds: 30 }
  await assert.rejects(email(), { code: "rate_limited", retryAfterSeconds: 30 })
  await owner.close()
})

test("不猜最近账号，恢复前核对服务器与用户身份", async () => {
  const { owner, entries, options, restores } = fixture()
  assert.equal(await owner.restore(), null)
  await options.recovery.save("B")
  entries[1].serverUrl = "https://other.test"
  await assert.rejects(owner.restore(), { code: "account_mismatch" })
  assert.deepEqual(restores, [])
  assert.equal(await options.recovery.read(), null)
})
test("A→B→A 丢弃旧视图操作和旧失效事件，当前登录失效立即撤下", async () => {
  const { owner, login, events, ended, manager } = fixture()
  const a = await login()
  const b = await owner.switchTo({ targetId: a.targetId, key: "B" })
  const next = await owner.switchTo({ targetId: b.targetId, key: "A" })
  assert.notEqual(a.targetId, next.targetId)
  events[0]("expired")
  assert.deepEqual(ended, [])
  await assert.rejects(owner.leave(a.targetId, true), { code: "stale_target" })
  assert.equal(owner.initialize(next.targetId), null)
  events[2]("expired")
  assert.throws(() => owner.initialize(next.targetId), { code: "stale_target" })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(ended, [next.targetId])
  assert.equal(manager.current(), null)
})
test("托管终止只清自动恢复、回收视图一次，不再关闭管理器", async () => {
  const { login, manager, options, events, ended } = fixture()
  const session = await login()
  let closes = 0
  manager.close = async () => {
    closes++
  }
  events[0]("failed")
  events[0]("expired")
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(ended, [session.targetId])
  assert.equal(await options.recovery.read(), null)
  assert.equal(closes, 0)
})
test("换号校验失败保留原实例；旧实例已关闭则不恢复错误账号", async () => {
  const { owner, login, manager, options, ended } = fixture()
  const a = await login()
  const change = () => owner.switchTo({ targetId: a.targetId, key: "B" })
  manager.switchTo = async () => {
    throw { code: "network" }
  }
  await assert.rejects(change(), { code: "network" })
  assert.equal(owner.initialize(a.targetId), null)
  assert.equal(await options.recovery.read(), "A")
  manager.switchTo = async () => {
    await manager.close()
    throw { code: "storage" }
  }
  await assert.rejects(change(), { code: "storage" })
  assert.equal(await options.recovery.read(), null)
  assert.deepEqual(ended, [a.targetId])
})
test("先停自动恢复再登出；关闭进程则保留登录，不发撤销请求", async () => {
  const { owner, manager, login, options } = fixture()
  const a = await login()
  let count = 0
  manager.logout = async () => {
    count++
    assert.equal(await options.recovery.read(), null)
    await manager.close()
  }
  await owner.leave(a.targetId, true)
  assert.equal(await owner.restore(), null)
  await login()
  await Promise.all([owner.close(), owner.close()])
  assert.equal(await options.recovery.read(), "A")
  assert.equal(count, 1)
})
test("自动恢复偏好写入故障不阻止明确登出；保存的账号仍保护服务器地址", async () => {
  const { owner, manager, login, options, ended } = fixture()
  const current = await login()
  await assert.rejects(owner.protectServer(server.id), { code: "server_in_use" })
  options.recovery.save = async () => {
    throw Error("storage")
  }
  let revoked = false
  manager.logout = async () => {
    revoked = true
    await manager.close()
  }
  await assert.rejects(owner.leave(current.targetId, true), { code: "storage" })
  assert.equal(revoked, true)
  assert.deepEqual(ended, [current.targetId])
})
test("正在关闭时不再接受命令，迟到的登录不可发布，错误消息不带服务端内容", async () => {
  const { owner, manager, login } = fixture()
  function gate() {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { resolve, promise }
  }
  const started = gate(),
    release = gate()
  const signIn = manager.login
  manager.login = async () => {
    started.resolve()
    await release.promise
    return signIn()
  }
  const attempt = owner.run(login)
  await started.promise
  await assert.rejects(owner.run(login), { code: "busy" })
  const closing = owner.close()
  release.resolve()
  await assert.rejects(attempt, { code: "stale_target" })
  await closing
  assert.equal(manager.current(), null)
  await assert.rejects(owner.run(login), { code: "stale_target" })
  assert.equal(
    accountFailure({ code: "unexpected", message: "private" }).message,
    "账号操作未完成，请重试",
  )
})

for (const operation of ["switch", "close", "logout"] as const) {
  test(
    "cancelled integration guard preserves account and recovery selection: " + operation,
    async () => {
      let checks = 0
      const f = fixture(() => {
        checks++
        throw Object.assign(Error("cancelled"), { code: "cancelled" })
      })
      const connection = await f.login()
      const original = f.manager.current()
      const action =
        operation === "switch"
          ? f.owner.switchTo({ targetId: connection.targetId, key: "B" })
          : f.owner.leave(connection.targetId, operation === "logout")
      await assert.rejects(action, { code: "cancelled" })
      assert.equal(checks, 1)
      assert.equal(f.manager.current(), original)
      assert.equal(await f.options.recovery.read(), "A")
      assert.equal(f.ended.length, 0)
      await f.owner.close()
    },
  )
}

test("forced SDK expiry bypasses voluntary leave guard", async () => {
  let checks = 0
  const f = fixture(() => {
    checks++
    throw Error("cancelled")
  })
  await f.login()
  f.events[0]("expired")
  assert.equal(checks, 0)
  assert.equal(f.ended.length, 1)
  await f.owner.close()
})
