import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

const file = new URL("../src/features/conversation/composer/composer-accessory-panel.tsx", import.meta.url)
const code = ts.transpileModule(readFileSync(file, "utf8"), {
  fileName: "composer-accessory-panel.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

// 分别驱动系统可见性和动画帧，复现键盘消失但原生动画停在半途的情况。
function dock() {
  const listeners: Record<string, Function> = {}
  const frames = { state: "CLOSED", height: 0 }
  type Timing = { duration: number; easing: string; reduceMotion: string }
  type Move = Timing & { to: number }
  const timings: Move[] = []
  const pending = new Map<number, { at: number; run: () => void }>()
  let timersCreated = 0
  const cleanups: Function[] = []
  let now = 0
  function advance(ms: number) {
    now += ms
    for (const [id, task] of pending) {
      if (task.at > now) continue
      pending.delete(id)
      task.run()
    }
  }
  const previous: unknown[] = []
  const shared: { get: () => number | null; set: (next: number | null) => void }[] = []
  let layoutDeps: unknown[] | undefined
  let reactionIndex = 0, sharedIndex = 0
  let visible = false
  let measured: unknown
  const animation = { duration: () => animation, easing: () => animation, withInitialValues: () => animation, reduceMotion: () => animation }
  const api: Record<string, Function> = {}
  const effect = (fn: Function) => {
    const cleanup = fn()
    if (cleanup) cleanups.push(cleanup)
  }
  const jsx = (type: unknown, props: object) => ({ type, props })
  const modules: Record<string, unknown> = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useEffect: effect, useRef: (current: unknown) => ({ current }),
      useLayoutEffect(fn: Function, deps: unknown[]) {
        if (!layoutDeps || deps.some((value, index) => value !== layoutDeps?.[index])) fn()
        layoutDeps = deps
      },
      useState: (value: unknown) => typeof value === "function"
        ? [measured ?? value(), (next: unknown) => { measured = next }] : [value, () => {}],
    },
    "react-native": {
      Platform: { OS: "android" }, StyleSheet: { create: (styles: unknown) => styles },
      useWindowDimensions: () => ({ width: 400, height: 800 }),
      Keyboard: {
        metrics: () => undefined, isVisible: () => visible,
        addListener(name: string, fn: Function) {
          listeners[name] = fn
          return { remove: () => { delete listeners[name] } }
        },
      },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 24 }) },
    "react-native-reanimated": {
      FadeInDown: animation,
      Easing: { out: (curve: string) => "out-" + curve, cubic: "cubic", quad: "quad" },
      ReduceMotion: { System: "system" },
      KeyboardState: { OPENING: "OPENING", OPEN: "OPEN", CLOSING: "CLOSING", CLOSED: "CLOSED" },
      useAnimatedKeyboard: () => ({ state: { get: () => frames.state }, height: { get: () => frames.height } }),
      useSharedValue(value: number | null) {
        const id = sharedIndex++
        function set(next: number | null | Move) {
          if (next === null || typeof next !== "object") value = next
          else { timings.push(next); value = next.to }
        }
        return shared[id] ??= { get: () => value, set }
      },
      useAnimatedReaction(prepare: Function, react: Function) {
        const i = reactionIndex++
        const next = prepare()
        react(next, previous[i] ?? null)
        previous[i] = next
      },
      useAnimatedStyle: (style: Function) => style(),
      withTiming: (to: number, config: Timing) => ({ to, ...config }),
    },
    "react-native-worklets": { scheduleOnRN: (fn: Function) => fn(), scheduleOnUI: (fn: Function) => fn() },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }), useXGUIToast: () => ({}) },
  }
  runInNewContext(code, {
    exports: api, require: (id: string) => modules[id] ?? {},
    performance: { now: () => now },
    setTimeout(run: () => void, delay: number) {
      const id = 1000 + ++timersCreated
      pending.set(id, { at: now + delay, run })
      return id
    },
    clearTimeout: (id: number) => pending.delete(id),
  })
  function render(inputFocused: boolean, mode: "attachments" | null = null) {
    reactionIndex = sharedIndex = 0
    const panel = api.ComposerAccessoryPanel({ inputFocused, mode, onKeyboardShow() {} })
    return panel.type(panel.props).props.style.height
  }
  render(false)
  return {
    render, frames, timings, advance, pending,
    timersCreated: () => timersCreated,
    unmount() { for (const cleanup of cleanups) cleanup() },
    show(height = 300) { visible = true; listeners.keyboardDidShow({ endCoordinates: { height } }) },
    hide() { visible = false; listeners.keyboardDidHide() },
  }
}

test("Android 开合跟随原生逐帧高度，系统通知提前或迟到都不另起动画", () => {
  const { frames, render, show, hide, timings, advance } = dock()
  timings.length = 0
  frames.state = "UNKNOWN"
  show()
  assert.equal(render(true), 0)
  frames.state = "OPENING"
  frames.height = 94
  assert.equal(render(true), 70)
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
  assert.equal(render(false), 300)
  hide()
  frames.state = "CLOSING"
  for (const h of [296, 250, 194, 124, 54, 24]) {
    advance(32)
    frames.height = h
    assert.equal(render(false), h - 24)
  }
  frames.state = "CLOSED"
  assert.equal(render(false), 0)
  advance(500)
  frames.state = "OPENING"
  frames.height = 124
  assert.equal(render(true), 100)
  frames.height = 324
  frames.state = "OPEN"
  assert.equal(render(true), 300)
  show()
  assert.equal(render(true), 300)
  assert.deepEqual(timings, [])
})

test("Android 收起中断且没有隐藏通知时，从残留高度按面板曲线归位，迟到帧不能把输入栏抬起", () => {
  const { frames, render, show, timings, advance } = dock()
  show()
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
  timings.length = 0
  assert.equal(render(false), 300)
  frames.state = "CLOSING"
  frames.height = 296
  assert.equal(render(false), 272)
  advance(500)
  frames.state = "OPEN"
  assert.equal(render(false), 0)
  const close = { to: 0, duration: 180, easing: "out-cubic", reduceMotion: "system" }
  assert.deepEqual(timings, [close])
  const panel = dock()
  panel.render(false, "attachments")
  panel.timings.length = 0
  assert.equal(panel.render(false), 0)
  assert.deepEqual(panel.timings, [close])
})

test("Android 连续收起帧不逐帧创建任务，动画结束或离开页面后清除检查", () => {
  for (const finish of [true, false]) {
    const d = dock()
    d.frames.state = "OPEN"
    d.frames.height = 324
    d.show()
    d.render(true)
    d.timings.length = 0
    d.frames.state = "CLOSING"
    for (let i = 0; i < 30; i++) {
      d.frames.height = 324 - 10 * i
      assert.equal(d.render(false), 300 - 10 * i)
      d.advance(8)
      assert.ok(d.pending.size <= 1)
    }
    assert.ok(d.timersCreated() <= 3, "每帧都在创建延迟任务")
    if (finish) {
      d.frames.state = "CLOSED"
      d.frames.height = 0
      assert.equal(d.render(false), 0)
    } else d.unmount()
    assert.equal(d.pending.size, 0)
    d.advance(500)
    assert.deepEqual(d.timings, [])
  }
})

test("Android 返回键隐藏后忽略残留高度，面板独立占位，再次输入可恢复", () => {
  const { frames, render, show, hide, advance, timings } = dock()
  show()
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
  hide()
  assert.equal(render(true), 300)
  advance(500)
  assert.equal(render(true), 0)
  assert.equal(render(false, "attachments"), 300)
  assert.equal(render(false), 0)
  frames.state = "OPENING"
  frames.height = 124
  assert.equal(render(true), 100)
  frames.state = "OPEN"
  show()
  // 系统已报告最终高度，但原生进度停在 100；先等待下一帧，不能直接跳到 300。
  assert.equal(render(true), 100)
  advance(500)
  assert.equal(render(true), 300)
  assert.equal(timings.at(-1)?.to, 300)
})

test("Android 没有任何动画帧时才采用系统给出的可见高度，提前离开则取消", () => {
  for (const focused of [true, false]) {
    const { frames, render, show, advance, timings } = dock()
    timings.length = 0
    frames.state = "UNKNOWN"
    show()
    assert.equal(render(true), 0)
    if (!focused) render(false)
    advance(500)
    assert.equal(render(focused), focused ? 300 : 0)
    assert.equal(timings.length, focused ? 1 : 0)
  }
})

test("Android 不把输入法调高或调低误判为收起，重新弹起时取消之前的归位", () => {
  const { frames, render, show, advance, timings } = dock()
  timings.length = 0
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
  show(340)
  frames.state = "CLOSING"
  frames.height = 344
  assert.equal(render(true), 320)
  frames.state = "OPEN"
  frames.height = 364
  assert.equal(render(true), 340)
  assert.equal(render(false), 340)
  frames.state = "OPENING"
  frames.height = 248
  assert.equal(render(true), 224)
  advance(500)
  assert.equal(render(true), 224)
  assert.deepEqual(timings, [])
})

test("Android 焦点晚于首帧时仍跟随；上次中断后即使没有新打开通知也能重新输入", () => {
  const { render, frames, show, advance } = dock()
  frames.state = "OPENING"
  frames.height = 40
  show()
  assert.equal(render(false), 0)
  assert.equal(render(true), 16)
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
  render(false)
  advance(500)
  assert.equal(render(false), 0)
  assert.equal(render(true), 0, "重新聚焦不能复用停留在上一轮的高度")
  frames.state = "CLOSING"
  frames.height = 50
  assert.equal(render(true), 26)
  frames.state = "OPEN"
  frames.height = 324
  assert.equal(render(true), 300)
})
