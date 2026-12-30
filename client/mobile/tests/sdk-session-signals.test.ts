import assert from "node:assert/strict"
import test from "node:test"
import { createSessionSignals } from "../src/application/session/session-signals.ts"
import { stateProjection } from "../../sdk/typescript/common/state.ts"
import { createClient } from "../../sdk/typescript/client.ts"

function active(online = true) {
  const sdk = stateProjection()
  sdk.starting()
  sdk.started(online)
  return sdk
}

test("绑定读取 SDK 首值，换代后旧状态不再更新，终态立即禁止业务读", () => {
  const sdk = active()
  sdk.event("connection.changed", "ready")
  sdk.event("sync.completed", { scope: "all", failed: [] })
  const view = createSessionSignals(sdk.api, false)
  assert.equal(view.label(), "已连接")
  assert.equal(view.phase(), null)
  assert.equal(view.counts().ready, 0)
  view.receive({ name: "connection.changed", data: "ready" })
  assert.equal(view.counts().ready, 1)
  sdk.event("connection.changed", "disconnected")
  assert.notEqual(view.applicationCycle(), null)
  sdk.event("connection.changed", "ready")
  assert.equal(view.phase(), "syncing", "上次报告不能代替本轮校准")
  view.receive({ name: "sync.completed", data: { scope: "all", failed: [] } })
  assert.equal(view.phase(), null)
  sdk.end("expired")
  assert.equal(view.applicationCycle(), null)
  const partial = active()
  partial.event("connection.changed", "ready")
  partial.event("sync.completed", { scope: "all", failed: [{ id: "a", code: "network" }] })
  const slow = createSessionSignals(partial.api, false)
  assert.equal(slow.phase(), "syncDelayed")
  slow.close()
  const next = active()
  const detached = createSessionSignals(next.api, false)
  let updates = 0
  detached.subscribe(() => updates++)
  detached.close()
  next.network(false)
  assert.equal(updates, 0)
  assert.equal(detached.applicationCycle(), null)
})

test("局部补拉或旧内核未声明范围的事件不能令整轮同步提前结束", () => {
  const timings: string[] = []
  const sdk = active()
  const state = createSessionSignals(sdk.api, false, (event) => timings.push(event))
  sdk.event("connection.changed", "ready")
  state.receive({ name: "sync.completed", data: { scope: "targeted", failed: [] } })
  state.receive({ name: "sync.completed", data: { failed: [] } })
  assert.equal(state.phase(), "syncing")
  assert.deepEqual(timings, ["ready"])
  state.receive({ name: "sync.completed", data: { scope: "all", failed: [{ id: "x", code: "offline" }] } })
  assert.equal(state.phase(), "syncDelayed")
  state.receive({ name: "sync.completed", data: { scope: "all", failed: [] } })
  assert.equal(state.phase(), null)
  assert.deepEqual(timings, ["ready", "sync"])
})

test("发起模拟离线即暂停应用请求，不等连接事件；恢复失败及离线重开也不能放行", async (t) => {
  // 只模拟桥回执。切网的即时状态、失败与迟到事件使用真实 Client。
  let reply!: (error?: string) => void
  const client = await createClient({
    serverId: "test", serverUrl: "https://example.test", userId: crypto.randomUUID(),
    host: async (_, receive) => ({
      post(frame) {
        reply = (error) => receive({ t: "reply", id: frame.id, error })
        if (frame.op === "start") reply()
      },
      close() {},
    }),
  })
  t.after(() => client.close())
  await client.start()
  const state = createSessionSignals(client.state, false)
  const cycle = state.applicationCycle()
  const offline = client.setOnline(false)
  assert.equal(state.applicationCycle(), null)
  reply()
  await offline
  assert.equal(state.applicationCycle(), null)
  const failed = client.setOnline(true)
  reply("network")
  await assert.rejects(failed, /network/)
  assert.equal(state.applicationCycle(), null)
  const online = client.setOnline(true)
  assert.equal(state.applicationCycle(), null)
  reply()
  await online
  assert.notEqual(state.applicationCycle(), null)
  assert.notEqual(state.applicationCycle(), cycle)
  const stop = client.setOnline(false)
  reply("network")
  await assert.rejects(stop, /network/)
  assert.equal(state.applicationCycle(), null, "离线回执失败不能越过 SDK 已撤销的联网许可")

  const restored = createSessionSignals(active(false).api, false)
  assert.equal(restored.label(), "离线")
  assert.equal(restored.applicationCycle(), null)
  restored.network(true)
  assert.equal(restored.applicationCycle(), null)
})

test("高频消息只累计诊断计数；旧待发检查不能清掉新故障", () => {
  const state = createSessionSignals(active().api, false)
  let updates = 0
  const stop = state.subscribe(() => updates++)
  for (let i = 0; i < 100; i++) state.receive({ name: "messages.changed", data: { conversationId: "a" } })
  assert.equal(updates, 0)
  assert.equal(state.counts().changes, 100)
  const failure = { name: "outbox.failed", data: { code: "storage" } } as const
  state.receive(failure)
  const revision = state.outboxRevision()
  state.receive(failure)
  state.confirmEmpty(revision)
  assert.equal(state.outboxError(), true)
  state.confirmEmpty(state.outboxRevision())
  assert.equal(state.outboxError(), false)
  stop()
  state.receive(failure)
  assert.equal(updates, 3)
})

test("本地复核期间不提前显示已连接，离线不能被系统网络信号覆盖", () => {
  const sdk = active()
  const state = createSessionSignals(sdk.api, true)
  assert.equal(state.phase(), "noNetwork")
  state.network(true)
  sdk.event("connection.changed", "ready")
  assert.equal(state.label(), "本地只读")
  assert.equal(state.applicationCycle(), null)
  assert.equal(state.phase(), "noNetwork")
  state.verified()
  assert.equal(state.label(), "已连接")
  assert.equal(state.phase(), null)
  sdk.network(false)
  state.network(false)
  state.network(true)
  assert.equal(state.label(), "离线")
  assert.equal(state.phase(), null)
  const newSDK = active()
  const next = createSessionSignals(newSDK.api, false)
  assert.equal(next.counts().ready, 0)
  newSDK.event("connection.changed", "ready")
  next.network(false)
  next.timeout("syncing")
  assert.equal(next.phase(), "noNetwork")
})
