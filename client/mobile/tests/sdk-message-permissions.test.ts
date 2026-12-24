import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import {
  allowsMessageAction,
  conversationPermissions,
} from "../src/domain/messages/conversation-permissions.ts"

const group = { type: "group", canSend: true } as const
const message = { role: "me", body: { type: "text", content: "测试" }, canRevoke: true } as const

test("菜单已打开后撤销发言权限：旧回调不能添加回应或撤回，仍允许转发及取消自己的回应", async () => {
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
  const row = { ...message, id: "one", reactions: [{ text: "赞", reactedByMe: true }] }
  const history = { messages: [row], confirmed: [{ ...row, conversationId: "room", seq: 1 }] }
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
    "react-native": { AppState: { currentState: "active" }, Keyboard: { dismiss() {} } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/domain/messages/conversation-permissions": { allowsMessageAction },
    "@/domain/messages/message-presenter": { formatClientMessageBodySummary: () => "测试" },
    "@/features/conversation/composer/emoji-catalog": { emojiItems: [] },
    "@/features/conversation/messages/message-haptics": { triggerMessageActionHaptic() {} },
    "@/native/message-selection-actions": { addMessageSelectionActionListener() {} },
    "@/xgui": { useXGUIToast: () => ({}), XGUIActionSheet: "sheet", XGUIDialog: "confirm" },
  }
  const hooks: Record<string, (...args: unknown[]) => any> = {}
  runInNewContext(code, { exports: hooks, require: (key: string) => dependencies[key] ?? {} })
  const render = (canSend: boolean, visible = true) => {
    cursor = 0
    const client = {
      messages: {
        react: async ({ reacted }: { reacted: boolean }) => writes.push(reacted),
        revoke: () => assert.fail("不能撤回"),
      },
    }
    return hooks.useMessageActions(
      client,
      "room",
      history,
      conversationPermissions({ ...group, canSend }, "full", true),
      visible,
    )
  }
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
