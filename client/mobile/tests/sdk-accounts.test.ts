import assert from "node:assert/strict"
import { test } from "node:test"
import type { SDKManager, SDKSession } from "../src/adapters/sdk/contracts.ts"
import {
  activateAccount,
  configuredAccounts,
  needsVerification,
  verifyWorkspace,
  removeSavedAccount,
  savedAccounts,
  subscribeAccount,
} from "../src/application/session/accounts.ts"
import { sdkServerTarget } from "../src/adapters/sdk/target.ts"
import { accountItems } from "../src/features/accounts/sdk-account-items.ts"
import { recentLoginEmail, reauthHint } from "../src/application/session/login-assistance.ts"
import { exitAccount, type ConfirmExit } from "../src/application/session/account-exit.ts"
import { createNetworkRecovery } from "../src/application/connectivity/network-recovery.ts"
import {
  activateWorkspaceAccount,
  automaticAccount,
  disableAutoRestore,
  canChangeServer,
  autoKey,
  endWorkspaceSession,
  rememberSession,
  resumeWorkspace,
  validSDKServer,
} from "../src/application/session/account-recovery.ts"

const server = { id: "test", url: "https://EXAMPLE.test/" }
const scope = sdkServerTarget(server)
function account(id: string, lastUsedAt: number) {
  return {
    ...scope,
    key: id.repeat(64),
    userId: id,
    lastUsedAt,
    user: { id, name: "测试", avatar: "", nickname: "" },
  }
}
const a = account("a", 1),
  b = account("b", 2)
const signal = new AbortController().signal

test("首次登录后只存当前账号键，连续冷启动不会切换到更近的账号", async () => {
  const data = new Map<string, string>()
  const storage = {
    async getItem(k: string) {
      return data.get(k) ?? null
    },
    async setItem(k: string, value: string) {
      data.set(k, value)
    },
  }
  const servers = [{ ...server, name: "本机", isBuiltIn: false }]
  const first = fixture()
  first.sdk.login = async () => first.open(a.key)
  await activateWorkspaceAccount({
    sdk: first.sdk, server: servers[0], servers, storage, signal, wasOffline: false,
    action: { type: "login", credentials: { email: "a@example.test", password: "fixture" } },
    checkRecovery: async () => {},
  })
  assert.deepEqual([...data], [[autoKey, a.key]])
  await first.sdk.close()
  for (let i = 0; i < 2; i++) {
    const { sdk } = fixture()
    sdk.list = async () => assert.fail("有明确账号键时不需要枚举")
    const restored = await resumeWorkspace(sdk, servers, await storage.getItem(autoKey), signal)
    assert.equal(restored?.account.key, a.key)
    await sdk.close()
  }
})

test("恢复记录写后无法读回、保存过程中实例被替换时，不能误报保存成功", async () => {
  const { sdk, open } = fixture()
  let key: string | null = null
  const storage = {
    async getItem() {
      return null as string | null
    },
    async setItem(_k: string, value: string) {
      key = value
    },
  }
  await assert.rejects(rememberSession(storage, sdk, open(a.key)), /auto_save_failed/)
  assert.equal(key, "off")
  storage.getItem = async () => {
    open(b.key)
    return key
  }
  await assert.rejects(rememberSession(storage, sdk, open(a.key)), /auto_save_failed/)
  assert.equal(key, "off")
})

test("清除恢复记录首次写盘失败后，同进程重试仍写盘，重启不再尝试恢复旧账号", async () => {
  let disk = a.key, memory = disk, writes = 0
  const storage = {
    async getItem() { return memory },
    async setItem(k: string, value: string) {
      assert.equal(k, autoKey)
      memory = value
      if (++writes === 1) throw Error("storage")
      disk = memory
    },
  }
  await assert.rejects(disableAutoRestore(storage), /auto_clear_failed/)
  assert.equal(disk, a.key)
  await disableAutoRestore(storage)
  assert.equal(writes, 2)
  memory = disk
  assert.equal(await automaticAccount(storage), null)
  const { sdk, open } = fixture()
  assert.equal(await resumeWorkspace(sdk, [], disk, signal), null)
  await rememberSession(storage, sdk, open(b.key))
  assert.equal(disk, b.key)
  assert.equal(await automaticAccount(storage), b.key)
})

test("仅冷启动网络异常且本机会话有效才允许离线，重连必须复核原实例", async () => {
  const config = { ...server, name: "本机", isBuiltIn: false }
  for (const code of ["unauthorized", "invalid_session", "account_mismatch", "storage", "network"]) {
    const { sdk, calls } = fixture()
    sdk.canOpenOffline = async (key) => key === a.key
    sdk.switchTo = async () => {
      throw { code }
    }
    const attempt = resumeWorkspace(sdk, [config], a.key, signal)
    if (code !== "network") {
      await assert.rejects(attempt)
      assert.deepEqual(calls, [])
      continue
    }
    const local = (await attempt)!
    assert.equal(needsVerification(local.client), true)
    assert.deepEqual(calls, ["offline:" + a.key])
    await assert.rejects(verifyWorkspace(sdk, local))
    assert.equal(needsVerification(local.client), true)
    sdk.switchTo = async () => local
    assert.equal(await verifyWorkspace(sdk, local), true)
    assert.equal(needsVerification(local.client), false)
  }
  const { sdk, calls } = fixture()
  sdk.canOpenOffline = async () => false
  sdk.switchTo = async () => {
    throw { code: "network" }
  }
  await assert.rejects(resumeWorkspace(sdk, [config], a.key, signal))
  assert.deepEqual(calls, [])
})

async function offlineRecovery() {
  const { sdk, open } = fixture()
  sdk.canOpenOffline = async () => true
  sdk.switchTo = async () => {
    throw { code: "network" }
  }
  const session = (await resumeWorkspace(
    sdk,
    [{ ...server, name: "测试", isBuiltIn: false }],
    a.key,
    signal,
  ))!
  const state = { active: true, busy: false, disconnected: false, verified: 0, rejected: 0, reconnect: 0 }
  session.client.reconnect = async () => {
    state.reconnect++
  }
  const recovery = createNetworkRecovery({
    sdk,
    session,
    foreground: () => state.active,
    busy: () => state.busy,
    disconnected: () => state.disconnected,
    verified(next) {
      assert.equal(next.client, session.client)
      state.verified++
    },
    async rejected() {
      state.rejected++
    },
  })
  return { sdk, session, open, state, recovery }
}

const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
test("前台离线冷启：网络恢复立即打断退避，不需要切后台，验证成功不再轮询", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { sdk, session, recovery, state } = await offlineRecovery()
  let calls = 0
  sdk.switchTo = async (key) => {
    assert.equal(key, a.key)
    if (++calls === 1) throw { code: "offline" }
    return session
  }
  t.mock.timers.tick(3000)
  await drain()
  assert.equal(calls, 1)
  assert.equal(needsVerification(session.client), true)
  recovery.wake()
  await drain()
  assert.equal(state.verified, 1)
  assert.equal(needsVerification(session.client), false)
  t.mock.timers.tick(60000)
  recovery.wake()
  await drain()
  assert.equal(calls, 2)
  assert.equal(state.reconnect, 0)
  recovery.close()
})

test("复核途中联网：连续网络通知合并成一次补试，不并发、不丢失唤醒", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { sdk, session, recovery, state } = await offlineRecovery()
  const pending = Promise.withResolvers<SDKSession>()
  let calls = 0
  sdk.switchTo = async () => (++calls === 1 ? pending.promise : session)
  t.mock.timers.tick(3000)
  recovery.wake()
  recovery.wake()
  assert.equal(calls, 1)
  pending.reject({ code: "timeout" })
  await drain()
  t.mock.timers.tick(0)
  await drain()
  assert.equal(calls, 2)
  assert.equal(state.verified, 1)
  recovery.close()
})

test("后台或交接时不抢占恢复，换实例后迟到的唤醒和复核都无效", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { sdk, session, open, recovery, state } = await offlineRecovery()
  const pending = Promise.withResolvers<SDKSession>()
  let calls = 0
  sdk.switchTo = async () => {
    calls++
    return pending.promise
  }
  state.active = false
  recovery.pause()
  recovery.wake()
  t.mock.timers.tick(30000)
  state.active = true
  state.busy = true
  recovery.wake()
  assert.equal(calls, 0)
  state.busy = false
  t.mock.timers.tick(1000)
  assert.equal(calls, 1)
  const other = open(b.key)
  pending.resolve(session)
  await drain()
  recovery.wake()
  assert.equal(calls, 1)
  assert.equal(state.verified + state.rejected, 0)
  assert.equal(sdk.current(), other)
  recovery.close()
})

test("身份被拒绝只收回一次，不因网络变化反复验证；手动离线不强制联网", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { sdk, state, recovery } = await offlineRecovery()
  sdk.switchTo = async () => {
    throw { code: "unauthorized" }
  }
  recovery.wake()
  await drain()
  recovery.wake()
  t.mock.timers.tick(30000)
  await drain()
  assert.equal(state.rejected, 1)
  assert.equal(state.verified, 0)
  recovery.close()
  const other = await offlineRecovery()
  other.sdk.switchTo = async () => other.session
  other.recovery.wake()
  await drain()
  other.session.client.setOnline = async () => assert.fail("不能主动修改用户的联网选择")
  other.recovery.wake()
  assert.equal(other.state.reconnect, 0)
  other.state.disconnected = true
  other.recovery.wake()
  assert.equal(other.state.reconnect, 1)
  other.recovery.close()
  other.recovery.wake()
  assert.equal(other.state.reconnect, 1)
})

test("默认网络切换可恢复假在线，首次上报、短时重复和主动离线不重连", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 })
  let connection = "ready", calls = 0
  const session = { client: {
    state: { current: () => ({ connection }) },
    reconnect: async () => { calls++ },
  } } as unknown as SDKSession
  const recovery = createNetworkRecovery({
    sdk: { current: () => session } as SDKManager,
    session,
    foreground: () => true,
    busy: () => false,
    disconnected: () => connection === "disconnected",
    verified() {},
    rejected: async () => {},
  })
  recovery.wake()
  assert.equal(calls, 0)
  recovery.wake(true)
  await drain()
  recovery.wake(true)
  await drain()
  assert.equal(calls, 1)
  t.mock.timers.tick(5000)
  connection = "offline"
  recovery.wake(true)
  assert.equal(calls, 1)
  recovery.close()
})

test("偏好存储故障不阻止退出，本机移除失败不能显示退出成功", async () => {
  const { sdk, open } = fixture()
  const original = open(a.key)
  sdk.logout = async () => {
    await sdk.close()
  }
  const fail = async () => {
    throw Error("storage")
  }
  const result = await endWorkspaceSession(sdk, original, true, fail)
  assert.match(result.status, /已退出/)
  assert.equal(result.confirmed, false)
  assert.equal(sdk.current(), null)
  const next = open(a.key)
  sdk.logout = async () => {
    await sdk.close()
    throw { code: "local_logout_unconfirmed" }
  }
  await assert.rejects(endWorkspaceSession(sdk, next, true, fail), { code: "local_logout_unconfirmed" })
})

test("关闭或登出后发现本地存储失败必须告知草稿风险", async () => {
  for (const logout of [false, true]) {
    const { sdk, open } = fixture()
    const current = open(a.key)
    const close = sdk.close
    const fail = async () => {
      await close()
      throw { code: "storage" }
    }
    if (logout) sdk.logout = fail
    else sdk.close = fail
    const result = await endWorkspaceSession(sdk, current, logout, async () => {})
    assert.equal(result.confirmed, false)
    assert.match(result.status, /草稿可能未保存/)
  }
})

test("偏好清理迟迟没有返回时先执行安全退出，不阻塞撤销", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { sdk, open } = fixture()
  const current = open(a.key)
  sdk.logout = async () => {
    await sdk.close()
  }
  const pending = endWorkspaceSession(sdk, current, true, () => new Promise(() => {}))
  assert.equal(sdk.current(), null)
  t.mock.timers.tick(2001)
  const result = await pending
  assert.match(result.status, /恢复记录清理失败/)
  assert.equal(result.confirmed, false)
})

test("严重隔离故障即使管理器已撤下实例也通知一次；普通失败不终止订阅", () => {
  const { sdk, open } = fixture()
  const session = open(a.key)
  let emit!: (event: { name: string; data: unknown }) => void
  session.client.subscribe = (fn) => {
    emit = fn
    return () => {}
  }
  const events: string[] = []
  subscribeAccount(sdk, session, (e) => events.push(e.name))
  emit({ name: "outbox.failed", data: { code: "storage" } })
  sdk.current = () => null
  emit({ name: "sync.failed", data: { scope: "history", marked: false } })
  emit({ name: "auth.expired", data: null })
  assert.deepEqual(events, ["outbox.failed", "sync.failed"])
})

test("冷启动只恢复记录的账号，未选择、地址改变和退出期间不登录", async () => {
  const { sdk, calls } = fixture()
  const config = { ...server, name: "本机回环", isBuiltIn: false }
  assert.equal(await resumeWorkspace(sdk, [config], null, signal), null)
  assert.equal(await resumeWorkspace(sdk, [config], "unknown", signal), null)
  assert.equal(await resumeWorkspace(sdk, [{ ...config, url: "https://changed.test/" }], a.key, signal), null)
  const cancel = new AbortController()
  const pending = resumeWorkspace(sdk, [config], a.key, cancel.signal)
  cancel.abort()
  assert.equal(await pending, null)
  assert.deepEqual(calls, [])
  assert.equal((await resumeWorkspace(sdk, [config], a.key, signal))?.account.key, a.key)
  assert.equal(await resumeWorkspace(sdk, [config], b.key, signal), null)
  assert.equal(await canChangeServer(sdk, config), false)
  assert.equal(await canChangeServer(sdk, { ...config, id: "new" }), true)
  assert.equal(await canChangeServer(sdk, { ...config, id: "new", url:"http://example.test" }), true)
  assert.equal(validSDKServer("http://example.test/"), false)
  assert.equal(validSDKServer("https://example.test/?q=1"), false)
})

function fixture() {
  const rows = [
    a,
    b,
    { ...account("c", 9), serverUrl: "https://other.example.test" },
    { ...account("d", 10), serverId: server.id },
  ]
  const calls: string[] = []
  let active: SDKSession | null = null
  function open(key: string) {
    const row = rows.find((item) => item.key === key)!
    active = { account: row, client: {} as SDKSession["client"] }
    return active
  }
  const sdk: SDKManager = {
    async getSavedAccount(key) {
      return rows.find((row) => row.key === key) ?? null
    },
    async list() {
      return rows
    },
    current: () => active,
    async restore(key, options) {
      calls.push(options?.online === false ? "offline:" + key : "restore:" + key)
      return open(key)
    },
    async switchTo(key) {
      calls.push("switch:" + key)
      return open(key)
    },
    async remove(key) {
      calls.push("remove:" + key)
      if (active?.account.key === key) active = null
    },
    async close() {
      active = null
    },
    async logout() {
      assert.fail("移除不应该远程登出")
    },
    createAuth() {
      return assert.fail()
    },
    async login() {
      return assert.fail()
    },
  }
  return { sdk, open, calls, rows }
}

function exitFixture() {
  const { sdk, open, calls, rows } = fixture()
  const session = open(a.key)
  let remembered = a.key
  const servers = [{ ...server, name: "服务器", isBuiltIn: false }]
  sdk.canOpenOffline = async () => true
  sdk.logout = async () => {
    calls.push("logout")
    await sdk.close()
  }
  sdk.logoutSaved = async key => {
    calls.push("revoke:" + key)
    return true
  }
  const options = {
    sdk, session, servers, account: a, signal, offline: () => false,
    confirm: (async () => "logout") as ConfirmExit,
    storage: {
      async getItem() { return remembered },
      async setItem(key: string, value: string) {
        assert.equal(key, autoKey)
        calls.push(value === "off" ? "clear" : "remember:" + value)
        remembered = value
      },
    },
  }
  return { sdk, options, calls, rows, open }
}

test("即使本机有其他可用账号，退出后也不自动切换，重启保持未登录", async () => {
  const { sdk, options, calls } = exitFixture()
  const result = await exitAccount(options)
  assert.equal(result?.closed, true)
  assert.equal(sdk.current(), null)
  assert.deepEqual(calls, ["logout", "clear"])
  assert.equal((await sdk.getSavedAccount(b.key))?.key, b.key)
  const remembered = await automaticAccount(options.storage)
  assert.equal(remembered, null)
  assert.equal(await resumeWorkspace(fixture().sdk, options.servers, remembered, signal), null)
})

test("取消不做操作；非当前账号登出不干扰当前账号，离线时不能改为本机移除", async () => {
  const { sdk, options, calls } = exitFixture()
  await exitAccount({ ...options, confirm: async () => "cancel" })
  assert.deepEqual(calls, [])
  await exitAccount({ ...options, account: b })
  assert.deepEqual(calls, ["revoke:" + b.key])
  assert.equal(await automaticAccount(options.storage), a.key)
  assert.equal(sdk.current()?.client, options.session.client)
  await assert.rejects(exitAccount({ ...options, account: b, offline: () => true }), /saved_logout_unavailable/)
  assert.deepEqual(calls, ["revoke:" + b.key])
  assert.equal(sdk.current()?.client, options.session.client)
})

test("登出失败、手动离线或操作中止时不得改登其他账号", async () => {
  for (const cause of ["remote", "cleanup", "offline", "aborted"]) {
    const { sdk, options, calls } = exitFixture()
    const task = new AbortController()
    if (cause === "remote") sdk.logout = async () => { await sdk.close(); throw Error("network") }
    if (cause === "cleanup") options.storage.setItem = async () => { throw Error("storage") }
    if (cause === "offline") options.offline = () => true
    if (cause === "aborted") sdk.logout = async () => { await sdk.close(); task.abort() }
    const result = await exitAccount({ ...options, signal: task.signal })
    assert.equal(sdk.current(), null, cause)
    if (cause !== "cleanup") assert.equal(await automaticAccount(options.storage), null, cause)
    assert.equal(calls.some(c => /^(restore|offline|switch):/.test(c)), false, cause)
    if (cause === "remote") assert.match(result!.status, /未能确认/)
  }
})

test("确认期间目标账号已变更，旧桥无撤销能力，均不能静默降级为本地移除", async () => {
  const { sdk, options, rows, calls } = exitFixture()
  await assert.rejects(exitAccount({ ...options, account: b, confirm: async () => {
    rows[1] = { ...b, lastUsedAt: 10 }
    return "logout"
  } }), /account_changed/)
  rows[1] = b
  sdk.logoutSaved = undefined
  await assert.rejects(exitAccount({ ...options, account: b }), /saved_logout_unavailable/)
  assert.deepEqual(calls, [])
  assert.equal(sdk.current()?.client, options.session.client)
})

test("登录提示只取同服务器最近的有效摘要，服务器改址或身份不符不预填", async () => {
  const { sdk, rows } = fixture()
  const first = { ...a, user: { ...a.user, email: "a@example.test" } }
  const last = { ...b, user: { ...b.user, email: " b@example.test " } }
  const wrong = { ...last, lastUsedAt: 100, user: first.user }
  rows.splice(0, 2, first, last, wrong)
  assert.equal(await recentLoginEmail(sdk, server), "b@example.test")
  assert.equal(await recentLoginEmail(sdk, { ...server, url: "https://changed.test" }), "")
  assert.equal(reauthHint([server], wrong), undefined)
  assert.equal(reauthHint([{ ...server, id: "new" }], first), undefined)
  assert.deepEqual(reauthHint([server], first), {serverId:server.id, url:server.url, email:"a@example.test"})
})

test("冷启动失效只提示已授权账号，断网、错号和存储故障不当成登录失效", async () => {
  const servers = [{ ...server, name: "本机", isBuiltIn: false }]
  for (const code of ["unauthorized", "expired_session", "network", "account_mismatch", "storage"]) {
    const { sdk } = fixture()
    sdk.switchTo = async () => { throw { code } }
    const expired: string[] = []
    await assert.rejects(resumeWorkspace(sdk, servers, a.key, signal, row => expired.push(row.key)), {code})
    assert.deepEqual(expired, ["unauthorized", "expired_session"].includes(code) ? [a.key] : [])
    assert.equal(sdk.current(), null)
  }
})

test("杀进程后全量列表缺项仍按已授权的精确账号恢复，不能改登最近账号", async () => {
  const { sdk, calls } = fixture()
  sdk.list = async () => []
  const servers = [{ ...server, name: "本机", isBuiltIn: false }]
  const restored = await resumeWorkspace(sdk, servers, a.key, signal)
  assert.equal(restored?.account.key, a.key)
  assert.deepEqual(calls, ["switch:" + a.key])
  await sdk.close()
  sdk.getSavedAccount = async () => b
  assert.equal(await resumeWorkspace(sdk, servers, a.key, signal), null)
  assert.equal(sdk.current(), null)
})

test("冷启动按当前服务器最近记录恢复，指定切换使用稳定键，拒绝跨服及旧普通账号", async () => {
  const { sdk, calls, rows } = fixture()
  const saved = await savedAccounts(sdk, server)
  assert.deepEqual(
    saved.map((row) => row.key),
    [b.key, a.key],
  )
  const items = accountItems(saved, a.key)
  assert.equal(items[0].isCurrent, true)
  assert.equal(items[0].accountId, a.key)
  assert.notEqual(items[0].target.id, items[1].target.id)
  await activateAccount(sdk, server, { type: "recent" }, signal)
  await activateAccount(sdk, server, { type: "switch", key: a.key }, signal)
  await activateAccount(sdk, server, { type: "switch", key: a.key }, signal)
  for (const row of rows.slice(2)) {
    await assert.rejects(
      activateAccount(sdk, server, { type: "switch", key: row.key }, signal),
      /account_not_found/,
    )
    await assert.rejects(removeSavedAccount(sdk, server, row.key, signal), /account_not_found/)
  }
  assert.deepEqual(calls, ["restore:" + b.key, "switch:" + a.key])
})

test("移除前重新校验范围，不远程登出，不让其他账号自动上线", async () => {
  const { sdk, open, calls, rows } = fixture()
  const original = open(a.key)
  rows.reverse()
  await removeSavedAccount(sdk, server, b.key, signal)
  assert.equal(sdk.current(), original)
  await removeSavedAccount(sdk, server, a.key, signal)
  assert.equal(sdk.current(), null)
  assert.deepEqual(calls, ["remove:" + b.key, "remove:" + a.key])
  await assert.rejects(removeSavedAccount(sdk, server, b.key, AbortSignal.abort()), /cancelled/)
  assert.equal(calls.length, 2)
})

test("跨服账号只匹配配置中的原始身份；交接后失败只恢复原服务器的实例", async () => {
  const { sdk, rows, open, calls } = fixture()
  const other = { id: "another", url: "https://b.example.test/" }
  const third = { ...account("x", 20), ...sdkServerTarget(other) }
  rows.push(third)
  const list = await configuredAccounts(sdk, [server, other])
  assert.deepEqual(
    list.map((row) => row.account.key),
    [third.key, b.key, a.key],
  )
  assert.equal(list[0].server.id, other.id)
  assert.equal((await configuredAccounts(sdk, [{ ...other, url: server.url }])).length, 0)
  open(a.key)
  sdk.switchTo = async (key) => {
    assert.equal(key, third.key)
    await sdk.close()
    throw Error("network")
  }
  await assert.rejects(activateAccount(sdk, other, { type: "switch", key: third.key }, signal), /network/)
  assert.deepEqual(calls, ["restore:" + a.key])
  assert.equal(sdk.current()?.account.key, a.key)
})

function switching() {
  const { sdk, open } = fixture()
  const original = open(a.key)
  const servers = [{ ...server, name: "测试", isBuiltIn: false }]
  const data = new Map([[autoKey, a.key]])
  const storage = {
    async getItem(key: string) {
      return data.get(key) ?? null
    },
    async setItem(key: string, value: string) {
      data.set(key, value)
    },
  }
  const change = (
    action: Parameters<typeof activateWorkspaceAccount>[0]["action"] = { type: "switch", key: b.key },
  ) =>
    activateWorkspaceAccount({
      sdk,
      server: servers[0],
      servers,
      action,
      signal,
      storage,
      wasOffline: false,
      checkRecovery: async () => {},
    })
  return { sdk, open, original, data, storage, change, servers }
}

test("切换校验失败及原实例关闭后回退，重启仍恢复原账号", async () => {
  for (const closed of [false, true]) {
    const { sdk, original, data, servers, change } = switching()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    sdk.switchTo = async () => {
      started.resolve()
      await gate.promise
      if (closed) await sdk.close()
      throw Error("network")
    }
    const pending = change()
    await started.promise
    const during = data.get(autoKey)
    gate.resolve()
    await assert.rejects(pending, /network/)
    assert.equal(during, a.key)
    assert.equal(data.get(autoKey), a.key)
    assert.equal(sdk.current()?.account.key, a.key)
    assert.equal(sdk.current()?.client === original.client, !closed)
    const restarted = fixture()
    const restored = await resumeWorkspace(restarted.sdk, servers, data.get(autoKey) ?? null, signal)
    assert.equal(restored?.account.key, a.key)
  }
})

test("切换失败保留原账号，成功切换后冷启动只进入最后一次选中的账号", async () => {
  const { change, data, sdk, servers, storage } = switching()
  await change({ type: "switch", key: a.key })
  assert.equal(await automaticAccount(storage), a.key)
  await assert.rejects(change({ type: "switch", key: "missing" }), /account_not_found/)
  sdk.login = async () => {
    throw Error("unauthorized")
  }
  await assert.rejects(
    change({ type: "login", credentials: { email: "b@example.test", password: "fixture" } }),
    /unauthorized/,
  )
  assert.equal(data.get(autoKey), a.key)
  const next = await change()
  assert.equal(next.session.account.key, b.key)
  assert.equal(await automaticAccount(storage), b.key)
  await change({ type: "switch", key: a.key })
  const restored = await resumeWorkspace(fixture().sdk, servers, await automaticAccount(storage), signal)
  assert.equal(restored?.account.key, a.key)
})

test("添加账号成功后记住新登录的账号，不会恢复添加前的账号", async () => {
  const { sdk, open, storage, change } = switching()
  sdk.login = async () => open(b.key)
  await change({ type: "login", credentials: { email: "b@example.test", password: "fixture" } })
  assert.equal(await automaticAccount(storage), b.key)
})

test("旧版停用标记不会误登，用户手动恢复一次后下次启动自动进入", async () => {
  const { change, data, sdk, storage, servers } = switching()
  await sdk.close()
  data.set(autoKey, "off")
  assert.equal(await resumeWorkspace(sdk, servers, await automaticAccount(storage), signal), null)
  const result = await change({ type: "recent" })
  assert.equal(result.session.account.key, b.key)
  const next = await resumeWorkspace(fixture().sdk, servers, await automaticAccount(storage), signal)
  assert.equal(next?.account.key, b.key)
})

test("新账号恢复记录写入失败时，重启不能误进旧账号", async () => {
  const { change, storage, servers } = switching()
  const write = storage.setItem
  storage.setItem = async (key, value) => {
    if (value === b.key) throw Error("storage")
    await write(key, value)
  }
  await assert.rejects(change(), /auto_save_failed/)
  assert.equal(await resumeWorkspace(fixture().sdk, servers, await automaticAccount(storage), signal), null)
})

test("原账号记录清除失败或假成功时不能发布新账号，也不清除其他登录", async () => {
  for (const reject of [false, true]) {
    const { change, storage, sdk, data } = switching()
    storage.setItem = async () => {
      if (reject) throw Error("storage")
    }
    await assert.rejects(change(), /auto_clear_failed/)
    assert.equal(sdk.current(), null)
    assert.equal(data.get(autoKey), a.key)
    assert.ok(await sdk.getSavedAccount(b.key))
  }
})

test("切换前验证失败保留旧实例，交接后失败只恢复原账号并保留模拟离线状态", async () => {
  const { sdk, open, calls } = fixture()
  const original = open(a.key)
  const change = () => activateAccount(sdk, server, { type: "switch", key: b.key }, signal, true)
  sdk.switchTo = async () => {
    throw Error("network")
  }
  await assert.rejects(change(), /network/)
  assert.equal(sdk.current(), original)
  assert.deepEqual(calls, [])
  sdk.switchTo = async () => {
    await sdk.close()
    throw Error("network")
  }
  await assert.rejects(change(), /network/)
  assert.equal(sdk.current()?.account.key, a.key)
  assert.notEqual(sdk.current()?.client, original.client)
  assert.deepEqual(calls, ["offline:" + a.key])
})

test("A→B→A 重开同账号后迟到的旧消息和失效事件均无效，真实失效即使 current 已空仍只上报一次", async () => {
  const { sdk, open } = fixture()
  const received: string[] = []
  function watch(key: string) {
    const current = open(key)
    let emit!: Parameters<SDKSession["client"]["subscribe"]>[0]
    current.client.subscribe = (fn) => {
      emit = fn
      return () => {}
    }
    const stop = subscribeAccount(sdk, current, (e) => received.push(key[0] + ":" + e.name))
    return { emit, stop }
  }
  const first = watch(a.key)
  first.emit({ name: "messages.changed" })
  const second = watch(b.key)
  first.emit({ name: "auth.expired" })
  second.emit({ name: "device.reported" })
  const reopened = watch(a.key)
  first.emit({ name: "notification.incoming" })
  first.stop()
  second.stop()
  await sdk.close()
  first.emit({ name: "auth.expired" })
  second.emit({ name: "auth.expired" })
  reopened.emit({ name: "auth.expired" })
  reopened.emit({ name: "auth.expired" })
  reopened.stop()
  assert.deepEqual(received, ["a:messages.changed", "b:device.reported", "a:auth.expired"])
})
