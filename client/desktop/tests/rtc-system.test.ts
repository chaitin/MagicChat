import assert from "node:assert/strict"
import test from "node:test"
import { DesktopRTCSystem } from "../src/main/rtc-system.ts"
import type { DesktopRTCSystemState } from "../src/shared/rtc-system.ts"
const id = "11111111-1111-4111-8111-111111111111"
const second = "22222222-2222-4222-8222-222222222222"
function setup() {
  let now = 1000,
    active = true,
    stops = 0,
    starts = 0,
    closes = 0
  const actions: any[] = []
  let clicked!: (action: "accept" | "reject" | "open") => void
  const throttling: boolean[] = []
  const system = new DesktopRTCSystem({
    now: () => now,
    isActiveTarget: () => active,
    preventSleep: () => ++starts,
    allowSleep: () => {
      stops++
    },
    backgroundThrottling: (v) => throttling.push(v),
    action: (v) => actions.push(v),
    createWindow: (_call, action, closed) => {
      clicked = action
      return {
        close: () => {
          closes++
          closed()
        },
      }
    },
  })
  const state: DesktopRTCSystemState = {
    targetId: "target",
    controllerId: id,
    active: false,
    incoming: { sessionId: id, invitationId: second, name: "Caller", expiresAt: 31000 },
  }
  return {
    system,
    state,
    actions,
    throttling,
    click: (action: "accept" | "reject" | "open") => clicked(action),
    now: (value: number) => {
      now = value
    },
    accountGone: () => {
      active = false
    },
    stats: () => ({ stops, starts, closes }),
  }
}
test("system accept is scoped and deduplicated by the invitation", () => {
  const h = setup()
  h.system.sync(h.state)
  h.click("accept")
  h.system.sync(h.state)
  assert.equal(h.actions.length, 1)
  assert.equal(h.actions[0].targetId, "target")
  assert.equal(h.actions[0].controllerId, id)
  assert.equal(h.stats().closes, 1)
})
test("active call holds one power lease and stops on end or renderer silence", () => {
  const h = setup()
  h.system.sync({ ...h.state, active: true, incoming: null })
  h.system.sync({ ...h.state, active: true, incoming: null })
  assert.equal(h.stats().starts, 1)
  h.now(22000)
  h.system.tick()
  assert.equal(h.stats().stops, 1)
  assert.deepEqual(h.throttling, [false, true])
})
test("account invalidation closes native call and rejects late buttons", () => {
  const h = setup()
  h.system.sync({ ...h.state, active: true })
  h.accountGone()
  h.click("reject")
  h.system.tick()
  assert.equal(h.actions.length, 0)
  assert.equal(h.stats().stops, 1)
  assert.equal(h.stats().closes, 1)
})
test("old controller cleanup cannot close the replacement call", () => {
  const h = setup()
  h.system.sync({ ...h.state, active: true })
  h.system.sync({ ...h.state, controllerId: second, active: true })
  h.system.clear("target", id)
  assert.equal(h.stats().stops, 1)
  h.system.clear("target", second)
  assert.equal(h.stats().stops, 2)
})
test("absolute invitation deadline disables late native accept", () => {
  const h = setup()
  h.system.sync(h.state)
  h.now(31001)
  h.click("accept")
  h.system.tick()
  assert.equal(h.actions.length, 0)
  assert.equal(h.stats().closes, 1)
})
