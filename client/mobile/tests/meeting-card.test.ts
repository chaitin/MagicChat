import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { normalizeClientMessageBody } from "../src/data/messages/message-normalizer.ts"

const rtc = {
  session_id: "11111111-1111-4111-8111-111111111111",
  purpose: "session_ended",
  version: 2,
  kind: "meeting",
  media_mode: "video",
  duration_seconds: 125,
}
const card = {
  type: "card",
  title: "视频会议",
  description: "会议结束",
  url: `/meetings/${rtc.session_id}`,
  rtc,
}

test("source meeting cards retain their mobile card body", () => {
  const before = structuredClone(card)
  assert.deepEqual(normalizeClientMessageBody(card), card)
  assert.deepEqual(card, before)
})

test("text with RTC metadata stays ordinary text", () => {
  assert.deepEqual(normalizeClientMessageBody({ type: "text", content: "会议", rtc }), {
    type: "text",
    content: "会议",
  })
})

test("ordinary text with an invalid reference stays ordinary text", () => {
  assert.deepEqual(
    normalizeClientMessageBody({
      type: "text",
      content: "会议",
      rtc: { ...rtc, session_id: "invalid" },
    }),
    { type: "text", content: "会议" },
  )
})

// Exercise the shared iOS/Android rendering branch without loading native modules.
const source = readFileSync(
  new URL("../src/features/conversation/messages/message-body.tsx", import.meta.url),
  "utf8",
)
const ast = ts.createSourceFile("body.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const statement = ast.statements.find(
  (n) =>
    ts.isVariableStatement(n) &&
    n.declarationList.declarations.some((d) => d.name.getText(ast) === "MessageBody"),
)!
const compiled = ts.transpileModule(statement.getText(ast), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
  },
}).outputText

test("mobile meeting cards use the meeting action and preserve long-press handling", () => {
  const exports: any = {}
  runInNewContext(compiled, {
    exports,
    memo: (fn: any) => fn,
    useXGUITheme: () => ({ colors: {} }),
    useXGUIToast: () => ({}),
    useRouter: () => ({}),
    useRouter: () => ({ push() {} }),
    useMessageRendering: () => ({ compactText: true }),
    useRef: (current: any) => ({ current }),
    MeetingMessageCard: "MeetingMessageCard",
    React: { createElement: (type: any, props: any) => ({ type, props }) },
  })
  const onMessageLongPress = () => {}
  const node = exports.MessageBody({ body: normalizeClientMessageBody(card), onMessageLongPress })
  assert.equal(node.type, "MeetingMessageCard")
  assert.equal(node.props.reference.session_id, rtc.session_id)
  assert.equal(node.props.content, card.description)
  assert.equal(node.props.onLongPress, onMessageLongPress)
})
