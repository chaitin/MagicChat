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
