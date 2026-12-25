import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { accountItems } from "@/features/accounts/sdk-account-items"
import { parseServerManagementMode } from "@/features/accounts/account-management-model"
import type { XGUIActionSheetProps } from "@/xgui"

test("SDK 账号列表将当前身份置顶，重名跨服账号不共享头像和无障碍状态", () => {
  const rows = ["a", "b"].map((id) => ({
    key: id.repeat(64),
    userId: "one",
    serverId: id,
    serverUrl: "https://" + id + ".invalid",
    lastUsedAt: 1,
    user: { id: "one", avatar: "", name: "测试", nickname: "", email: "tester@example.test" },
  }))
  const list = accountItems(rows, rows[1].key)
  assert.deepEqual(
    list.map((r) => r.accountId),
    [rows[1].key, rows[0].key],
  )
  assert.equal(list[0].accessibilityLabel, "tester@example.test，当前账号")
  assert.equal(list[1].accessibilityLabel, "tester@example.test，可切换")
  assert.notEqual(list[0].target.id, list[1].target.id)
  assert.equal(rows[0].serverId, "a")
})

test("添加账号和管理服务器入口不接受旧版重认证参数", () => {
  assert.equal(parseServerManagementMode("add-account"), "add-account")
  assert.equal(parseServerManagementMode("manage"), "manage")
  for (const mode of [undefined, "reauth", "unknown"])
    assert.equal(parseServerManagementMode(mode), "default")
})

test("退出菜单只保留退出和取消，无额外提示；退场期间离开页面或切到后台不会退出账号", async () => {
  const file = new URL("../src/features/accounts/confirm-account-exit.tsx", import.meta.url)
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: "confirm-account-exit.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const app = { currentState: "active" }
  const slots: unknown[] = []
  let cursor = 0, leave: (() => void) | undefined
  const modules: Record<string, unknown> = {
    react: {
      useCallback: (fn: Function) => fn,
      useRef: (current: unknown) => slots[cursor++] ??= { current },
      useState(value: unknown) {
        const index = cursor++
        if (!(index in slots)) slots[index] = value
        return [slots[index], (next: unknown) => { slots[index] = next }]
      },
    },
    "react-native": { AppState: app },
    "expo-router": { useFocusEffect: (fn: () => () => void) => { leave ??= fn() } },
    "react/jsx-runtime": { jsx: (type: string, props: XGUIActionSheetProps) => ({ type, props }) },
    "@/xgui": { XGUIActionSheet: "sheet" },
  }
  const api: Record<string, Function> = {}
  runInNewContext(code, { exports: api, require: (id: string) => modules[id] ?? assert.fail(id) })
  function render() {
    cursor = 0
    return api.useAccountExitSheet()
  }
  function show() {
    const answer = render().confirmAccountExit()
    const { exitSheet } = render()
    assert.equal(exitSheet.type, "sheet")
    const props: XGUIActionSheetProps = exitSheet.props
    assert.equal(props.open, true)
    assert.equal(props.title, undefined)
    assert.equal(props.description, undefined)
    assert.equal(props.actions.length, 1)
    assert.equal(props.actions[0].label, "退出登录")
    return { answer, props }
  }
  const cancelled = show()
  cancelled.props.onOpenChange(false)
  cancelled.props.onAnimationComplete?.(false)
  assert.equal(await cancelled.answer, "cancel")
  for (const choice of ["logout", "background", "leave"] as const) {
    const { answer, props } = show()
    const action = props.actions[0]
    assert.equal(action.deferUntilClosed, true)
    action.onBeforePress?.()
    props.onOpenChange(false)
    props.onAnimationComplete?.(false)
    if (choice === "background") app.currentState = "background"
    if (choice === "leave") leave!()
    action.onPress()
    assert.equal(await answer, choice === "background" || choice === "leave" ? "cancel" : "logout")
    app.currentState = "active"
  }
})
