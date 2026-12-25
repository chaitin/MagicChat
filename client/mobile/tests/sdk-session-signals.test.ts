import assert from "node:assert/strict"
import test from "node:test"
import { createSessionSignals } from "../src/application/session/session-signals.ts"

test("局部补拉或旧内核未声明范围的事件不能令整轮同步提前结束", () => {
  const timings: string[] = []
  const state = createSessionSignals(false, (event) => timings.push(event))
  state.receive({ name: "connection.changed", data: "ready" })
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

test("高频消息只累计诊断计数；旧待发检查不能清掉新故障", () => {
  const state = createSessionSignals(false)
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
  const state = createSessionSignals(true)
  assert.equal(state.phase(), "noNetwork")
  state.network(true)
  state.receive({ name: "connection.changed", data: "ready" })
  assert.equal(state.label(), "本地只读")
  assert.equal(state.phase(), "noNetwork")
  state.verified()
  assert.equal(state.label(), "已连接")
  assert.equal(state.phase(), null)
  state.receive({ name: "connection.changed", data: "offline" })
  state.network(false)
  state.network(true)
  assert.equal(state.label(), "离线")
  assert.equal(state.phase(), null)
  const next = createSessionSignals(false)
  assert.equal(next.counts().ready, 0)
  next.receive({ name: "connection.changed", data: "ready" })
  next.network(false)
  next.timeout("syncing")
  assert.equal(next.phase(), "noNetwork")
})
