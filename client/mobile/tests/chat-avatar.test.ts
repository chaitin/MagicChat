import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { test } from "node:test"
import ts from "typescript"
import { createAvatarViewport } from "../src/components/avatar/avatar-viewport.ts"
import { sdkAvatarLoader } from "../src/adapters/sdk/avatars.ts"
import type { SDKSession } from "../src/adapters/sdk/contracts.ts"
import { sdkAvatarServer } from "../src/adapters/sdk/target.ts"
import * as strategy from "../src/components/avatar/avatar-strategy.ts"

const source = (path: string) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8")

test("首屏只预取可见气泡的头像，同人合并；后续按需加载，离屏、失焦和退出中断", async () => {
  const requests: string[] = []
  const signals: AbortSignal[] = []
  const session = {
    account: { key: "u", userId: "u", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: { avatars: {
      async acquire(kind: string, id: string, { signal }: { signal: AbortSignal }) {
        requests.push(kind + ":" + id)
        signals.push(signal)
        return new Promise<null>(resolve => signal.addEventListener("abort", () => resolve(null)))
      },
    } },
  } as unknown as SDKSession
  const load = sdkAvatarLoader({ current: () => session }, session)
  const server = sdkAvatarServer(session.account)
  const viewport = createAvatarViewport()
  const observe = (row: string, id: string, type: "user" | "app" = "user") => viewport.watch(row, () => {
    const cancel = new AbortController()
    void load(server, { id, type }, cancel.signal, false, "v1")
    return () => cancel.abort()
  })
  const off = [observe("a", "1"), observe("b", "1"), observe("c", "1", "app"), observe("d", "2")]
  viewport.setActive(true)
  assert.deepEqual(requests, [], "只被 FlatList 提前挂载时不读取")
  viewport.update(new Set(["a", "b", "c"]))
  assert.deepEqual(requests, ["user:1", "app:1"])
  viewport.update(new Set(["b", "c"]))
  assert.equal(signals[0].aborted, false)
  viewport.update(new Set(["d"]))
  assert.deepEqual(requests, ["user:1", "app:1", "user:2"])
  assert.ok(signals[0].aborted && signals[1].aborted)
  viewport.setActive(false)
  assert.ok(signals[2].aborted)
  viewport.update(new Set(["e"]))
  off.push(observe("e", "3"))
  assert.equal(requests.length, 3)
  viewport.setActive(true)
  assert.equal(requests.at(-1), "user:3")
  off.forEach(stop => stop())
  assert.ok(signals.every(signal => signal.aborted))
})

test("头像独立按实际相交的消息加载，不复用三屏图片窗口或改变 50% 已读阈值", () => {
  const code = source("features/conversation/messages/message-list.tsx")
  assert.match(code, /viewabilityConfigCallbackPairs=\{/)
  assert.doesNotMatch(code, /\bonViewableItemsChanged=\{/)
  assert.match(code, /itemVisiblePercentThreshold: 50/)
  assert.match(code, /viewAreaCoveragePercentThreshold: 0/)
  assert.match(code, /<ChatAvatarViewport.Provider/)
  assert.match(source("features/conversation/messages/message-bubble.tsx"), /chatMessageId=\{message\.id\}/)
})

// 只执行挂载时的同步渲染，不运行异步 effect；能直接捕捉首帧闪出的默认图标。
function firstFrame() {
  const colors = { background0: "底色", indigo: "蓝色", textOnColor: "白色" }
  const react = {
    createContext: (value: unknown) => ({ value }),
    useContext: (context: any) => context.value,
    useState: (init: any) => [typeof init === "function" ? init() : init, () => {}],
    useEffect() {},
  }
  const jsx = (type: any, props: any) => typeof type === "function" ? type(props) : { type, ...props }
  const modules: Record<string, unknown> = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { View: "View", Image: "普通图片", StyleSheet: {}, Platform: { OS: "android" } },
    "expo-image": { Image: "缩略图" },
    "@/xgui": { useXGUITheme: () => ({ colors }) },
    "@/components/icons/app-icon": { AppIcon: "图标" },
    "@/components/avatar/avatar-strategy": strategy,
    "./avatar-layers": { ProjectCover: "项目封面" },
    "@/diagnostics/mobile-perf": {}, "@/diagnostics/mobile-memory": {},
  }
  function component(name: string) {
    const js = ts.transpileModule(source("components/avatar/" + name + ".tsx"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
    }).outputText
    const exports: Record<string, any> = {}
    runInNewContext(js, { exports, require: (id: string) => modules[id] ?? {} })
    return exports
  }
  const avatar = component("avatar-source")
  modules["./avatar-source"] = avatar
  const { AppAvatar } = component("app-avatar")
  const server = { id: "a", url: "https://example.test" }
  const props = { type: "user", entityId: "member", server, size: "$3", accessibilityLabel: "小满" }
  const draw = (extra: object) => AppAvatar({ ...props, ...extra })
  return { draw, loader: avatar.AvatarSource, server }
}

test("无头像、无资料和等待加载时都是 background0 纯色；有缓存直接显示同一人的上次头像", () => {
  const { draw, loader, server } = firstFrame()
  const chat = { chatMessageId: "m" }
  const empty = (props: object) => {
    const frame = draw({ ...chat, ...props })
    assert.equal(frame.style.backgroundColor, "底色")
    assert.equal(frame.style.width, 36)
    assert.equal(frame.accessibilityLabel, "小满")
    assert.ok(!frame.children)
  }
  empty({})
  loader.value = Object.assign(() => assert.fail("首次渲染不得发请求"), { peek: () => null })
  empty({ avatar: "https://example.test/not-a-download" })
  empty({ avatar: "" })
  loader.value.peek = (scope: typeof server, entity: { id: string; type: string }) =>
    scope.id === server.id && entity.type === "user" && entity.id === "member" ? { uri: "file:///cache/previous" } : null
  for (const avatar of ["", "v2"]) {
    const image = draw({ ...chat, avatar }).children
    assert.equal(image.type, "缩略图")
    assert.equal(image.source.uri, "file:///cache/previous")
    assert.equal(image.transition, 0)
    assert.equal(image.cachePolicy, "memory")
  }
  empty({ entityId: "other" })
  empty({ server: { ...server, id: "b" } })
  empty({ entityId: undefined })
  assert.equal(draw({}).children.type, "图标")
  assert.equal(draw({ avatar: "v1" }).style.backgroundColor, "蓝色")
  assert.equal(draw({ type: "project", entityId: undefined, avatar: "v1" }).type, "项目封面")
})
