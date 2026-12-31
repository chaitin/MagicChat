import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

const source = readFileSync(
  new URL("../src/features/conversation/history/conversation-timeline.tsx", import.meta.url),
  "utf8",
)
const compiled = ts.transpileModule(source, {
  fileName: "conversation-timeline.tsx",
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText

test("时间线撤销授权后保留定位和复制，不再提供任一写回调", () => {
  const calls: string[] = []
  const dependencies = {
    "react/jsx-runtime": { jsx: (type: string, props: object) => ({ type, props }) },
    "react-native": { Keyboard: { dismiss: () => calls.push("键盘") } },
    "@/components/feedback/content-state": { ContentState: "加载" },
    "@/diagnostics/mobile-perf": { MOBILE_PERF_ENABLED: false },
    "./history-list": { SDKHistoryList: "历史" },
  }
  const api = {} as typeof import("../src/features/conversation/history/conversation-timeline")
  runInNewContext(compiled, { exports: api, require: (id: keyof typeof dependencies) => dependencies[id] })
  const base = {
    page: { isLoading: false },
    display: { active: true },
    media: {},
    position: { anchor: "old", locate: (id: string) => calls.push(id) },
    events: { onLongPress: () => calls.push("复制"), dismissAccessory: () => calls.push("附件栏") },
  }
  const write = () => calls.push("写入")
  const editing = {
    canCreateTopic: true,
    canAddReaction: true,
    nativeSelection: true,
    react: write,
    vote: write,
    retry: write,
    mention: write,
  }
  const render = (props: unknown) =>
    api.ConversationTimeline(props as Parameters<typeof api.ConversationTimeline>[0])
  const before = render({ ...base, editing }).props
  const restricted = render({
    ...base,
    editing: { canCreateTopic: false, canAddReaction: false, nativeSelection: false, react: write },
  }).props
  assert.equal(restricted.useTextActionSheet, true)
  assert.equal(restricted.canCreateTopic || restricted.canRespondToChoice || restricted.canAddReaction, false)
  assert.equal(restricted.onSetReaction, write)
  assert.equal(restricted.onRetryMessage, undefined)
  assert.equal(restricted.onRespondChoice, undefined)
  assert.equal(restricted.onAvatarLongPress, undefined)
  const after = render(base).props
  for (const name of ["onSetReaction", "onRespondChoice", "onRetryMessage", "onAvatarLongPress"]) {
    assert.equal(before[name], write)
    assert.equal(after[name], undefined)
  }
  assert.equal(after.readOnly, true)
  assert.equal(after.canAddReaction || after.canCreateTopic || after.canRespondToChoice, false)
  after.onMessageLongPress()
  after.onLocateReplyMessage({ replyTo: { id: "被引用消息" } })
  assert.deepEqual(calls, ["复制", "键盘", "附件栏", "被引用消息"])
  assert.equal(render({ ...base, page: { isLoading: true } }).type, "加载")
  const pending = { ...base, position: { anchor: "" }, loading: { type: "首屏占位" } }
  const page = { isLoading: true, messages: [] }
  assert.equal(render({ ...pending, page }), pending.loading)
  assert.equal(render({ ...pending, page: { ...page, isLoading: false } }).type, "历史")
  assert.equal(render({ ...pending, page: { ...page, error: Error("失败") } }).type, "历史")
  assert.equal(render({ ...pending, page: { ...page, messages: [{}] } }).type, "历史")
})
