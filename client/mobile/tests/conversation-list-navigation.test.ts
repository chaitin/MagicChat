import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { buildConversationHref, buildTopicConversationHref } from "../src/navigation/conversations.ts"

const raw = readFileSync(new URL("../src/navigation/conversation-routes.tsx", import.meta.url), "utf8")
const ast = ts.createSourceFile("routes.tsx", raw, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const open = ast.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === "useOpenConversation",
)!
const code = ts.transpileModule(open.getText(ast), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

test("会话点击同步上锁，重新聚焦后才可再次打开，不接受失焦或旧账号的点击", () => {
  const paths: unknown[] = []
  const api: Record<string, Function> = {}
  let active = true,
    focused = true,
    fail = false,
    focus = () => {}
  runInNewContext(code, {
    exports: api,
    buildConversationHref,
    buildTopicConversationHref,
    useRouter: () => ({
      push: (href: unknown) => {
        if (fail) throw Error("取消")
        paths.push(href)
      },
    }),
    useNavigation: () => ({ isFocused: () => focused }),
    useSessionScope: () => ({ isCurrent: () => active }),
    useRef: (current: boolean) => ({ current }),
    useFocusEffect: (fn: () => void) => {
      focus = fn
    },
    useCallback: (fn: Function) => fn,
  })
  const visit = api.useOpenConversation({})
  visit({ id: "one" })
  visit({ id: "two" })
  assert.deepEqual(paths, [buildConversationHref("one")])
  focus()
  focused = false
  visit({ id: "two" })
  focused = true
  active = false
  visit({ id: "two" })
  assert.equal(paths.length, 1)
  active = true
  fail = true
  assert.throws(() => visit({ id: "two" }), /取消/)
  fail = false
  visit({ id: "two", topic: { parentConversationId: "one" } })
  assert.deepEqual(paths[1], buildTopicConversationHref("one", "two"))
})

test("进入聊天的会话信息和首屏消息共用 500ms，提前完成会取消提示", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 })
  const compiled = ts.transpileModule(raw, {
    fileName: "conversation-routes.tsx",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const jsx = (type: string, props: object) => ({ type, props })
  const noop = () => {}
  const api: Record<string, Function> = {}
  let shown = 0
  let cleanup: (() => void) | undefined
  const scope = {
    jsx, jsxs: jsx, ContentState: "提示", View: "占位", useLocalSearchParams: () => ({ conversationId: "one" }),
    useRouter: noop, useNavigation: noop, useSessionScope: noop, useFocusEffect: noop,
    useIsFocused: () => true, useRef: (current: unknown) => ({ current }),
    useMemo: (fn: Function) => fn(), useCallback: (fn: Function) => fn,
    useState: (init: unknown) => [typeof init === "function" ? init() : init, noop],
    useEffect: noop, useConversationBack: noop,
  }
  runInNewContext(compiled, { exports: api, require: () => scope, Date, setTimeout, clearTimeout })
  const route = api.SDKConversationRoute({ session: {} })
  const pending = route.type(route.props).props.children[1]
  assert.equal(typeof pending.type, "function")
  scope.useState = (init) => [typeof init === "function" ? init() : init, () => { shown++ }]
  scope.useEffect = (fn: Function) => { cleanup = fn() }
  const render = () => pending.type(pending.props)
  assert.equal(render().type, "占位")
  t.mock.timers.tick(320)
  cleanup?.()
  // 切到消息列表后重新挂载加载组件，不能重置计时。
  assert.equal(render().type, "占位")
  t.mock.timers.tick(179)
  assert.equal(shown, 0)
  t.mock.timers.tick(1)
  assert.equal(shown, 1)
  assert.equal(render().props.message, "正在读取会话")
})
