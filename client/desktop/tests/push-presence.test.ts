import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import test from "node:test"
import ts from "typescript"
import {
  screenSaverState,
  watchDesktopAvailability,
  watchLinuxScreenSaver,
} from "../src/main/desktop-availability.ts"
import {
  createPushPresenceReporter,
  PUSH_PRESENCE_HEARTBEAT_MS,
} from "../../shared/push-presence.ts"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test("活跃上报串行化，前台请求不会晚于随后的后台或退出请求", async () => {
  const calls: boolean[] = []
  let complete!: () => void
  const reporter = createPushPresenceReporter((foreground) => {
    calls.push(foreground)
    return calls.length === 1
      ? new Promise<void>((resolve) => {
          complete = resolve
        })
      : Promise.resolve()
  })
  reporter.report(true)
  reporter.report(false)
  reporter.report(true)
  reporter.stop()
  reporter.report(true)
  assert.deepEqual(calls, [true])
  complete()
  await tick()
  assert.deepEqual(calls, [true, false])
})

test("相同前台状态仍定时续租，网络失败不阻塞后续后台上报", async () => {
  const calls: boolean[] = []
  const reporter = createPushPresenceReporter(async (value) => {
    calls.push(value)
    if (calls.length === 1) throw new Error("offline")
  })
  assert.equal(PUSH_PRESENCE_HEARTBEAT_MS, 15_000)
  reporter.report(true)
  await tick()
  reporter.report(true)
  await tick()
  reporter.report(false)
  await tick()
  assert.deepEqual(calls, [true, true, false])
})

test("后台不重复写心跳，但前台请求失败后仍补报后台状态", async () => {
  const calls: boolean[] = []
  const reporter = createPushPresenceReporter(async (foreground) => {
    calls.push(foreground)
    if (foreground) throw new Error("response lost after server update")
  })
  reporter.report(false)
  await tick()
  reporter.report(false)
  await tick()
  assert.deepEqual(calls, [false])
  reporter.report(true)
  await tick()
  reporter.report(false)
  await tick()
  reporter.stop()
  await tick()
  assert.deepEqual(calls, [false, true, false])
})

function source(path: string) {
  const url = new URL(path, import.meta.url)
  return ts.createSourceFile(url.pathname, readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true)
}

test("Desktop只有窗口聚焦、系统活跃、未锁屏休眠时才上报活跃", () => {
  const file = source("../src/main/index.ts")
  let getter = ""
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "isDesktopActive")
      getter = node.initializer.getText(file)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(getter)
  let focused = true,
    idle = "active",
    idleStateUnavailable = false,
    destroyed = false,
    refreshes = 0
  const state = new Function(
    "mainWindow",
    "powerMonitor",
    `let desktopUnavailable = false; return { active: ${getter}, change: value => { desktopUnavailable = value } };`,
  )(
    { isFocused: () => focused, isDestroyed: () => destroyed },
    {
      getSystemIdleState: (seconds: number) => {
        assert.equal(seconds, 120)
        if (idleStateUnavailable) throw new Error("native idle API unavailable")
        return idle
      },
    },
  )
  const power = new EventEmitter()
  const stop = watchDesktopAvailability(
    power,
    (unavailable) => {
      refreshes++
      state.change(unavailable)
    },
    () => () => {},
  )
  assert.equal(state.active(), true)
  power.emit("lock-screen")
  power.emit("suspend")
  power.emit("resume")
  assert.equal(state.active(), false)
  power.emit("unlock-screen")
  assert.equal(state.active(), true)
  focused = false
  assert.equal(state.active(), false)
  focused = true
  idle = "idle"
  assert.equal(state.active(), false)
  idle = "active"
  idleStateUnavailable = true
  assert.equal(state.active(), false)
  idleStateUnavailable = false
  destroyed = true
  assert.equal(state.active(), false)
  assert.equal(refreshes, 2)
  stop()
  assert.equal(power.eventNames().length, 0)
})

test("提前解锁不解除休眠，切离用户会话也会暂停桌面操作", () => {
  const power = new EventEmitter()
  const states: boolean[] = []
  const stop = watchDesktopAvailability(
    power,
    (blocked) => states.push(blocked),
    () => () => {},
  )
  for (const event of [
    "suspend",
    "lock-screen",
    "unlock-screen",
    "user-did-resign-active",
    "resume",
  ]) {
    power.emit(event)
  }
  assert.deepEqual(states, [true])
  power.emit("user-did-become-active")
  assert.deepEqual(states, [true, false])
  stop()
})

test("Linux 屏保状态和系统休眠独立，忽略无关信号并在退出时移除监听", () => {
  const power = new EventEmitter()
  const states: boolean[] = []
  let notify!: (source: string, active: boolean) => void
  let stopped = false
  const stop = watchDesktopAvailability(
    power,
    (blocked) => states.push(blocked),
    (callback) => {
      notify = callback
      return () => {
        stopped = true
      }
    },
  )
  const service = "org.gnome.ScreenSaver"
  assert.equal(
    screenSaverState(
      service,
      "/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (true,)",
    ),
    true,
  )
  assert.equal(screenSaverState(service, "org.gnome.ScreenSaver.ActiveChanged (false,)"), false)
  assert.equal(screenSaverState(service, "org.gnome.ScreenSaver.Other (true,)"), undefined)
  notify(service, true)
  power.emit("suspend")
  power.emit("resume")
  assert.deepEqual(states, [true])
  notify(service, false)
  assert.deepEqual(states, [true, false])
  stop()
  assert.ok(stopped)
})

function linuxWatcher(query: (owner: boolean) => Promise<boolean | undefined>) {
  const service = "org.gnome.ScreenSaver"
  const states: boolean[] = []
  const monitors: { line: (value: string) => void; close: (missing: boolean) => void }[] = []
  const stop = watchLinuxScreenSaver(
    service,
    (_, blocked) => states.push(blocked),
    (line, close) => {
      monitors.push({ line, close })
      return () => {}
    },
    query,
  )
  return { service, states, monitors, stop }
}

test("屏保监控退出后重连并复核锁定状态，不把失联当作解锁", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { service, monitors, states, stop } = linuxWatcher(async (owner) =>
    owner ? false : undefined,
  )
  monitors[0].line(service + ".ActiveChanged (true,)")
  monitors[0].close(false)
  await tick()
  assert.deepEqual(states, [true])
  t.mock.timers.tick(5000)
  assert.equal(monitors.length, 2)
  monitors[1].line("The name " + service + " is owned by :1.99")
  await tick()
  assert.deepEqual(states, [true, false])
  monitors[1].close(false)
  stop()
  t.mock.timers.tick(30000)
  assert.equal(monitors.length, 2)
})

test("屏保服务消失时依据会话状态恢复，旧查询不能覆盖更新的加锁信号", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let resolve!: (value: boolean) => void
  const pending = new Promise<boolean>((done) => {
    resolve = done
  })
  const { service, monitors, states, stop } = linuxWatcher(async (owner) =>
    owner ? pending : false,
  )
  const { line } = monitors[0]
  line("The name " + service + " is owned by :1.80")
  line(service + ".ActiveChanged (true,)")
  resolve(false)
  await tick()
  assert.deepEqual(states, [true])
  line("The name " + service + " does not have an owner")
  await tick()
  assert.deepEqual(states, [true, false])
  stop()
})

test("重新连接后查询超时保留锁定，下一次成功查询可恢复截图", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let attempts = 0
  const { service, monitors, states, stop } = linuxWatcher(async () => {
    attempts++
    return attempts === 1 ? undefined : false
  })
  monitors[0].line(service + ".ActiveChanged (true,)")
  monitors[0].line("The name " + service + " is owned by :1.42")
  await tick()
  assert.deepEqual(states, [true])
  t.mock.timers.tick(5000)
  await tick()
  assert.deepEqual(states, [true, false])
  t.mock.timers.tick(10000)
  assert.equal(attempts, 2)
  stop()
})

test("缺少 gdbus 不重复启动子进程，停止时丢弃未完成的查询", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const missing = linuxWatcher(async () => undefined)
  missing.monitors[0].close(true)
  t.mock.timers.tick(60000)
  assert.equal(missing.monitors.length, 1)
  missing.stop()
  const current = linuxWatcher(async () => true)
  current.monitors[0].line("The name " + current.service + " is owned by :1.21")
  current.stop()
  await tick()
  assert.deepEqual(current.states, [])
})

test("Desktop未初始化或实时连接断开时不抑制手机通知", () => {
  const file = source("../src/main/account/account-runtime.ts")
  let body = ""
  function visit(node: ts.Node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === "refreshPushPresence")
      body = node.body!.getText(file)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(body)
  const run = new Function(body)
  for (const initialized of [false, true])
    for (const realtimeReady of [false, true])
      for (const active of [false, true]) {
        let result: boolean | undefined
        run.call({
          initialized,
          realtimeReady,
          input: { isDesktopActive: () => active },
          pushPresence: {
            report: (value: boolean) => {
              result = value
            },
          },
        })
        assert.equal(result, initialized && realtimeReady && active)
      }
})
