import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

// 运行实际 SDK 页注册、页面销毁和参数解析逻辑，模拟路由及 React 的挂载/释放。
function fixture() {
  const code = ts.transpileModule(
    readFileSync(new URL("../src/navigation/session-page.tsx", import.meta.url), "utf8"),
    {
      fileName: "session-page.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText
  let id = 0,
    back = 0,
    replace = "",
    canGoBack = true
  let params: Record<string, unknown> = {}
  let pages: unknown, remove: (() => void) | undefined
  const cleanup: (() => void)[] = []
  const routes: { pathname: string; params: Record<string, string> }[] = []
  const exports: Record<string, Function> = {}
  const effect = (fn: () => (() => void) | void) => {
    const stop = fn()
    if (stop) cleanup.push(stop)
  }
  const modules: Record<string, unknown> = {
    "expo-modules-core": { uuid: { v4: () => "key-" + ++id } },
    "expo-router": {
      useIsFocused: () => true,
      useLocalSearchParams: () => params,
      useRouter: () => ({
        push: (r: (typeof routes)[number]) => routes.push(r),
        back: () => back++,
        canGoBack: () => canGoBack,
        replace: (path: string) => {
          replace = path
        },
      }),
      useNavigation: () => ({
        addListener: (name: string, fn: () => void) => {
          assert.equal(name, "beforeRemove")
          remove = fn
          return () => {
            remove = undefined
          }
        },
      }),
    },
    "react/jsx-runtime": { jsx: (_: unknown, props: { value: unknown }) => props.value },
    react: {
      createContext: () => ({ Provider: "provider" }),
      useContext: () => pages,
      useState: (init: Function) => [init()],
      useRef: (current: unknown) => ({ current }),
      useLayoutEffect: effect,
      useEffect: effect,
      useSyncExternalStore: (_: unknown, read: Function) => read(),
    },
  }
  runInNewContext(code, { exports, require: (name: string) => modules[name] ?? assert.fail(name) })
  function resetSession() {
    pages = exports.SDKPageProvider({})
  }
  resetSession()
  return {
    resetSession,
    routes,
    open: (children: unknown, onDismiss = () => {}) =>
      exports.LivePage({ kind: "video-preview", children, onDismiss }),
    show(requestId: unknown, kind = "video-preview", hasBack = true) {
      params = { requestId }
      canGoBack = hasBack
      return exports.LivePageScreen({ kind })
    },
    dismiss: () => remove?.(),
    unmount: () =>
      cleanup
        .splice(0)
        .reverse()
        .forEach((fn) => fn()),
    exits: () => ({ back, replace }),
  }
}

test("视频路由只携带一次性键，退出通知来源，来源销毁后旧键不可重开", () => {
  const view = fixture()
  const content = { uri: "file:///fixture/clip.mp4", fileId: "private", account: "one" }
  let closed = 0
  view.open(content, () => {
    closed++
  })
  const route = view.routes[0]
  assert.equal(route.pathname, "/video-preview")
  assert.deepEqual(Object.keys(route.params), ["requestId"])
  assert.equal(route.params.requestId, "key-1")
  assert.equal(view.show(route.params.requestId), content)
  view.dismiss()
  assert.equal(closed, 1)
  view.unmount()
  assert.equal(view.show(route.params.requestId), null)
  assert.equal(view.exits().back, 1)
})

test("切换 SDK 账号或重开同一账号后，旧页面不能显示旧视频", () => {
  const view = fixture()
  view.open("上一实例")
  view.resetSession()
  view.open("新实例")
  assert.equal(view.show("key-1"), null)
  assert.equal(view.show("key-2"), "新实例")
  view.resetSession()
  assert.equal(view.show("key-2"), null)
})

test("无效、数组、类型不符的预览键不能恢复内容，无返回页时回到消息列表", () => {
  const view = fixture()
  view.open("内容")
  for (const key of [undefined, "", ["key-1"], "expired"]) assert.equal(view.show(key), null)
  assert.equal(view.show("key-1", "image-preview", false), null)
  assert.deepEqual(view.exits(), { back: 4, replace: "/messages" })
})
