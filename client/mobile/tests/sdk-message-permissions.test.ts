import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { uiChoice } from "../src/core/ui-message.ts"
import { isMessageChoiceAnswered } from "../src/domain/messages/message-choices.ts"
import { formatClientMessageBodySummary } from "../src/domain/messages/message-presenter.ts"
import * as stickers from "../src/features/conversation/stickers/sticker-resources.ts"
import { forwardableIds } from "../src/features/send-to/forward-batch.ts"
import type { MessageSelectionActionEvent } from "../src/native/message-selection-actions.ts"
import {
  allowsMessageAction,
  conversationPermissions,
} from "../src/domain/messages/conversation-permissions.ts"

const group = { type: "group", canSend: true } as const
const message = { role: "me", body: { type: "text", content: "测试" }, canRevoke: true } as const

function menuFixture(body: object = message.body, platform = "android") {
  const file = "../src/features/conversation/messages/use-sdk-message-actions.tsx"
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  const slots: unknown[] = []
  let cursor = 0
  const writes: boolean[] = []
  const favorites: string[] = [], notices: string[] = []
  const topics: string[] = []
  const votes: { conversationId: string; messageId: string; optionIds: string[] }[] = []
  const copied: string[] = []
  let listener: ((event: MessageSelectionActionEvent) => void) | undefined
  const dismissals: string[] = []
  const row = { ...message, body, id: "one", reactions: [{ text: "赞", reactedByMe: true }] }
  const history = { messages: [row], confirmed: [{ ...row, sender: { type: "user" }, conversationId: "room", seq: 1 }] }
  const jsx = (type: unknown, props: object) => ({ type, props })
  const dependencies: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const i = cursor++
        if (!(i in slots)) slots[i] = initial
        return [
          slots[i],
          (value: unknown) => {
            slots[i] = typeof value === "function" ? value(slots[i]) : value
          },
        ]
      },
      useRef(initial: unknown) {
        return (slots[cursor++] ??= { current: initial })
      },
      useMemo: (fn: () => unknown) => fn(),
      useCallback: (fn: unknown) => fn,
      useLayoutEffect: (fn: () => void) => fn(),
    },
    "react-native": { Platform: { OS: platform }, AppState: { currentState: "active" }, Keyboard: { dismiss: () => dismissals.push("键盘") } },
    "expo-clipboard": { async setStringAsync(text: string) { copied.push(text); return true } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/domain/messages/conversation-permissions": { allowsMessageAction },
    "@/domain/messages/message-presenter": { formatClientMessageBodySummary },
    "@/domain/messages/message-choices": { isMessageChoiceAnswered },
    "@/core/ui-message": { uiChoice },
    "@/features/conversation/composer/emoji-catalog": { emojiItems: [] },
    "@/features/conversation/composer/composer-accessory-panel": { EmojiSection: "emoji" },
    "@/features/conversation/messages/message-haptics": { triggerMessageActionHaptic() {} },
    "@/native/message-selection-actions": {
      addMessageSelectionActionListener(fn: (event: MessageSelectionActionEvent) => void) { listener = fn },
    },
    "@/features/send-to/forward-batch": { forwardableIds },
    "@/features/conversation/stickers/sticker-resources": stickers,
    "@/xgui": { useXGUIToast: () => ({ show: ({ message }: { message: string }) => notices.push(message) }), XGUIActionSheet: "sheet", XGUIDialog: "confirm" },
  }
  const hooks: Record<string, (...args: unknown[]) => any> = {}
  runInNewContext(code, { exports: hooks, require: (key: string) => dependencies[key] ?? {} })
  const client = {
    messages: {
      react: async ({ reacted }: { reacted: boolean }) => writes.push(reacted),
      vote: async (input: typeof votes[number]) => { votes.push(input) },
      revoke: () => assert.fail("不能撤回"),
    },
    stickers: { async add(id: string) { favorites.push(id); return { syncPending: false } } },
  }
  const render = (canSend: boolean, visible = true, owner = client) => {
    cursor = 0
    listener = undefined
    return hooks.useMessageActions(
      owner,
      "room",
      history,
      conversationPermissions({ ...group, canSend }, "full", true),
      visible,
      async (id: string) => { topics.push(id) },
    )
  }
  return { client, row, history, render, writes, topics, notices, favorites, votes, copied, dismissals, nativeAction: () => listener }
}

for (const platform of ["android", "ios"]) {
  const choice = {
    type: "choice", title: "何时？", selection: "single",
    options: [{ id: "a", label: "今天" }, { id: "b", label: "明天" }],
  }
  const body = { type: "ui", version: 1, blocks: [{ type: "text", text: "正文" }, { type: "row", items: [choice] }] }

  test(`${platform}: UI choices submit through the action hook and recheck permissions`, async () => {
    const f = menuFixture(body, platform)
    const actions = f.render(true)
    await actions.vote("one", ["a"])
    assert.deepEqual(JSON.parse(JSON.stringify(f.votes)), [{ conversationId: "room", messageId: "one", optionIds: ["a"] }])
    for (const invalid of [[], ["unknown"], ["a", "b"], ["a", "a"]]) await actions.vote("one", invalid)
    f.render(false)
    await actions.vote("one", ["b"])
    f.render(true, false)
    await actions.vote("one", ["b"])
    f.render(true, true, { ...f.client })
    await actions.vote("one", ["b"])
    f.render(true)
    f.history.confirmed[0] = { ...f.history.confirmed[0], seq: 0 }
    await actions.vote("one", ["b"])
    assert.equal(f.votes.length, 1)
    const plain = menuFixture({ type: "ui", version: 1, blocks: [{ type: "text", text: "正文" }] }, platform)
    await plain.render(true).vote("one", ["a"])
    assert.equal(plain.votes.length, 0)
  })

  test(`${platform}: UI message menu copies the public projection and rechecks visibility`, async () => {
    const text = "正文".repeat(500) + "末尾仍可复制"
    const f = menuFixture({ ...body, blocks: [{ type: "text", text }, choice] }, platform)
    f.render(true).onLongPress(f.row)
    const copy = f.render(true).sheets.props.children[0].props.actions.find((item: any) => item.label === "复制")
    assert.ok(copy)
    copy.onPress()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.copied, [formatClientMessageBodySummary(f.row.body as Parameters<typeof formatClientMessageBodySummary>[0], () => undefined)])
    assert.ok(f.copied[0].includes("末尾仍可复制"))
    assert.ok(f.copied[0].includes("今天"))
    f.render(true, false)
    copy.onPress()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.copied.length, 1)
  })
}

test("原生文本和 Markdown 菜单的多选从当前消息开始，可继续勾选和取消，不直接转发", () => {
  for (const type of ["text", "markdown"]) {
    const f = menuFixture({ type, content: "正文" })
    f.history.messages.push({ ...f.row, id: "two" })
    f.history.confirmed.push({ ...f.history.confirmed[0], id: "two", seq: 2 })
    f.render(true).attachComposer({ dismissAccessory: () => f.dismissals.push("面板") })
    f.nativeAction()!({ action: "multi_select", messageId: "one" })
    const active = f.render(true)
    assert.deepEqual([...active.selection.selected], ["one"])
    assert.equal(active.forward, null)
    assert.equal(f.nativeAction(), undefined)
    assert.deepEqual(f.dismissals, ["面板", "键盘"])
    active.selection.toggle("two")
    const next = f.render(true)
    assert.deepEqual([...next.selection.selected], ["one", "two"])
    next.cancelSelection()
    assert.equal(f.render(true).selection, undefined)
  }
})

test("多选转发只创建合并批次，至少两条，取消选人保留勾选，提交才退出", () => {
  const f = menuFixture()
  f.history.messages.push({ ...f.row, id: "two" })
  f.history.confirmed.push({ ...f.history.confirmed[0], id: "two", seq: 2 })
  f.render(true).onLongPress(f.row)
  const action = f.render(true).sheets.props.children[0].props.actions.find((item: any) => item.label === "多选")
  action.onPress()
  const first = f.render(true)
  first.forwardSelected()
  assert.equal(f.render(true).forward, null)
  first.selection.toggle("two")
  f.render(true).forwardSelected()
  const picker = f.render(true)
  assert.equal(picker.forward?.mode, "merged")
  assert.deepEqual([...picker.forward.messageIds], ["one", "two"])
  picker.closeForward(false)
  assert.equal(f.render(true).selection.selected.size, 2)
  f.render(true).forwardSelected()
  f.render(true).closeForward(true)
  assert.equal(f.render(true).selection, undefined)
})

test("多选时会话标题栏最右侧只有取消与转发，未满两条不能提交", () => {
  const file = "../src/features/conversation/conversation-view.tsx"
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const jsx = (type: unknown, props: object) => ({ type, props })
  const imports: Record<string, unknown> = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Platform: { OS: "android" }, View: "view" },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 8 }) },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }), XGUIButton: "filled" },
    "@/components/navigation/app-header": { AppHeader: "header" },
  }
  const exports: any = {}
  runInNewContext(code, { exports, require: (id: string) => imports[id] ?? {} })
  const calls: string[] = []
  const header = (count?: number) => exports.ConversationView({
    onBack: () => calls.push("取消"),
    selection: count == null ? undefined : { count, onForward: () => calls.push("转发") },
  }).props.children[0].props
  assert.equal(header().headerAction, undefined)
  for (const count of [0, 1, 2, 50]) {
    const h = header(count)
    assert.ok(h.sideWidth >= 90)
    const [cancel, forward] = h.headerAction.props.children
    assert.equal(cancel.type, "filled")
    assert.equal(forward.type, "filled")
    assert.equal(cancel.props.accessibilityLabel, "取消")
    assert.equal(forward.props.accessibilityLabel, "转发")
    assert.equal(forward.props.disabled, count < 2)
    if (count === 1) cancel.props.onPress()
    if (count === 2) forward.props.onPress()
  }
  assert.deepEqual(calls, ["取消", "转发"])
})

test("原生多选忽略失效或无关的消息事件，页面离开或切换账号后旧回调无效", () => {
  const f = menuFixture()
  f.render(true)
  const emit = f.nativeAction()!
  const pick = () => emit({ action: "multi_select", messageId: "one" })
  const confirmed = f.history.confirmed[0]
  for (const change of [{ seq: 0 }, { revokedAt: "now" }, { virtualType: "topic_source" }, { conversationId: "other" }]) {
    f.history.confirmed = [{ ...confirmed, ...change }]
    f.render(true)
    pick()
    assert.equal(f.render(true).selection, undefined)
  }
  f.history.confirmed = [confirmed]
  f.render(true, false)
  pick()
  f.render(true, true, { ...f.client })
  pick()
  assert.equal(f.render(true).selection, undefined)
  assert.deepEqual(f.dismissals, [])
  const other = menuFixture({ type: "sticker", stickerId: "builtin:0002" })
  other.render(true)
  other.nativeAction()!({ action: "multi_select", messageId: "one" })
  assert.equal(other.render(true).selection, undefined)
})

test("文字菜单能创建话题和打开撤回确认，失权、已有话题和他人消息不越权", () => {
  const f = menuFixture()
  f.render(true)
  const emit = f.nativeAction()!
  const create = () => emit({ action: "create_topic", messageId: "one" })
  const revoke = () => emit({ action: "revoke", messageId: "one" })
  f.render(false)
  create()
  revoke()
  assert.equal(f.render(false).sheets.props.children[1], null)
  const [row] = f.history.messages
  f.history.messages = [{ ...row, canRevoke: false, topic: { conversationId: "topic" } }]
  f.render(true)
  create()
  revoke()
  assert.deepEqual(f.topics, [])
  assert.equal(f.render(true).sheets.props.children[1], null)
  f.history.messages = [row]
  f.render(true)
  create()
  assert.deepEqual(f.topics, ["one"])
  revoke()
  assert.equal(f.render(true).sheets.props.children[1].props.title, "确认撤回这条消息？")
})

test("文字和 Markdown 点消息操作打开图片同款底框，再点贴表情才展示选择面板", async () => {
  for (const type of ["text", "markdown", "image"]) {
    const f = menuFixture({ type, content: "内容", stickerId: "builtin:0002" })
    const current = f.render(true)
    if (type === "image") current.onLongPress(f.row)
    else f.nativeAction()!({ action: "more", messageId: "one" })
    const sheet = f.render(true).sheets.props.children[0]
    assert.equal(sheet.type, "sheet")
    assert.equal(sheet.props.title, "消息操作")
    const options = sheet.props.actions
    for (const label of ["回复", "转发", "多选", "创建话题", "撤回", "贴表情"]) {
      assert.ok(options.some((item: any) => item.label === label), label)
    }
    options.find((item: any) => item.label === "贴表情").onPress()
    const panel = f.render(true).sheets.props.children[0].props
    assert.equal(panel.title, "贴表情")
    assert.equal(panel.open, true)
    assert.equal(panel.actions.length, 0)
    assert.deepEqual(f.writes, [])
    const emoji = panel.children.props.children
    assert.equal(emoji.type, "emoji")
    emoji.props.onSelect("👍")
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.writes, [true])
    assert.equal(f.render(true).sheets.props.children[0].props.open, false)
  }
})

test("菜单已打开后撤销发言权限：旧回调不能添加回应或撤回，仍允许转发及取消自己的回应", async () => {
  const { render, row, writes } = menuFixture()
  render(true).onLongPress(row)
  const old = render(true)
  const revoke = old.sheets.props.children[0].props.actions.find(
    (item: { label: string }) => item.label === "撤回",
  )
  const limited = render(false)
  const options = Array.from(
    limited.sheets.props.children[0].props.actions,
    (item: { label: string }) => item.label,
  )
  assert.deepEqual(options, ["转发", "多选", "复制"])
  revoke.onPress()
  assert.equal(render(false).sheets.props.children[1], null)
  await old.react("one", "新回应", true)
  await limited.react("one", "赞", false)
  render(false, false)
  await limited.react("one", "赞", false)
  assert.deepEqual(writes, [false])
})

test("合并记录与表情不展示贴表情，直接调用和旧回调也不能写回应", async () => {
  for (const type of ["sticker", "forward_bundle"]) {
    const f = menuFixture({ type, stickerId: "builtin:0002" })
    const actions = f.render(true)
    actions.onLongPress(f.row)
    const options = f.render(true).sheets.props.children[0].props.actions
    assert.ok(!options.some((item: any) => item.label === "贴表情"))
    await actions.react("one", "新回应", true)
    await actions.react("one", "赞", false)
    assert.deepEqual(f.writes, [])
  }
})

test("表情菜单保留收藏、转发和撤回，不复制；收藏提交前后都复核当前会话与账号", async () => {
  const body = { type: "sticker", stickerId: "builtin:0002" } as const
  const { render, row, client, history, favorites, notices } = menuFixture(body)
  const actions = () => render(true).sheets.props.children[0]?.props.actions as { label: string; onPress(): void }[]
  const [confirmed] = history.confirmed
  for (const invalid of [{ seq: 0 }, { conversationId: "other" }, { revokedAt: "now" }, { virtualType: "topic_source" }]) {
    history.confirmed = [{ ...confirmed, ...invalid }]
    render(true).onLongPress(row)
    assert.equal(actions(), undefined)
  }
  history.confirmed = [confirmed]
  render(true).onLongPress(row)
  const labels = Array.from(actions(), (a) => a.label)
  for (const label of ["回复", "转发", "多选", "撤回", "收藏该表情"]) assert.ok(labels.includes(label), label)
  assert.ok(!labels.includes("添加到我的收藏"))
  assert.ok(!labels.includes("复制"))
  const add = actions().find((a) => a.label === "收藏该表情")!.onPress
  render(false)
  add()
  render(true, false)
  add()
  render(true, true, { ...client, stickers: { ...client.stickers } })
  add()
  assert.deepEqual(favorites, [])
  render(true)
  add()
  add()
  render(true, false)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(favorites, [body.stickerId])
  assert.deepEqual(notices, [])
  render(true)
  add()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(notices, ["已添加到我的收藏"])
  assert.equal(allowsMessageAction(conversationPermissions(group, "limited", true), "favorite", { ...message, body }), false)
  assert.equal(allowsMessageAction(conversationPermissions(group, "full", true), "favorite", message), false)
})

test("默认只读与身份复核中不能同步已读、转发或写入", () => {
  const initial = conversationPermissions(group, "none", true)
  assert.equal(allowsMessageAction(initial, "copy", message), true)
  for (const state of [initial, conversationPermissions(group, "full", false)]) {
    for (const op of [
      "send",
      "read",
      "reply",
      "retry",
      "revoke",
      "forward",
      "favorite",
      "vote",
      "addReaction",
      "removeReaction",
      "createTopic",
    ] as const)
      assert.equal(state[op], false, op)
  }
})

test("无法发言时可转发可见历史和取消本人回应，解除禁言不升级用户授权", () => {
  for (const state of [
    conversationPermissions({ ...group, canSend: false }, "full", true),
    conversationPermissions(group, "limited", true),
  ]) {
    assert.ok(state.read && state.forward && state.removeReaction)
    assert.ok(
      !state.send && !state.retry && !state.addReaction && !state.reply && !state.vote && !state.createTopic,
    )
    assert.equal(allowsMessageAction(state, "revoke", message), false)
  }
  const app = conversationPermissions({ type: "app", canSend: false }, "limited", true)
  assert.equal(app.removeReaction, false)
})

test("具体消息仍受撤回权限、类型和话题归档限制", () => {
  const full = conversationPermissions(group, "full", true)
  assert.ok(full.read && full.send && full.retry && full.vote && full.addReaction)
  assert.equal(allowsMessageAction(full, "revoke", message), true)
  assert.equal(allowsMessageAction(full, "revoke", { ...message, canRevoke: false }), false)
  assert.equal(
    allowsMessageAction(full, "createTopic", {
      ...message,
      topic: { conversationId: "x", archived: false, recentReplies: [] },
    }),
    false,
  )
  assert.equal(allowsMessageAction(full, "vote", message), false)
  for (const row of [
    { ...message, role: "system" as const },
    { ...message, virtualType: "topic_source" as const },
    { ...message, body: { type: "revoked" as const } },
  ]) {
    assert.equal(allowsMessageAction(full, "forward", row), false)
    assert.equal(allowsMessageAction(full, "revoke", row), false)
  }
  for (const topic of [
    { archived: true, participating: true },
    { archived: false, participating: false },
  ]) {
    const state = conversationPermissions(
      { type: "topic", canSend: true, topic } as Parameters<typeof conversationPermissions>[0],
      "full",
      true,
    )
    assert.ok(state.topicReadOnly && !state.read && !state.send && !state.createTopic && !state.addReaction)
  }
})
