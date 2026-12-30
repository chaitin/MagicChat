import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

const source = ts.createSourceFile("tabs.tsx", readFileSync(new URL("../src/app/(app)/(drawer)/(tabs)/_layout.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const header = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "AppTabHeader")!
const code = ts.transpileModule(header.getText(source) + "\nexports.render = AppTabHeader", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText

test("plus menu opens one meeting action then a cancellable video/audio sheet", () => {
  const state: unknown[] = []
  const launches: string[] = []
  let cursor = 0
  let enabled = true
  const exports: any = {}
  runInNewContext(code, {
    exports,
    require: () => ({ jsx: (type: string, props: any) => ({ type, props }), jsxs: (type: string, props: any) => ({ type, props }) }),
    useRef: () => ({ current: null }),
    useState: (initial: unknown) => {
      const index = cursor++
      if (!(index in state)) state[index] = initial
      return [state[index], (value: unknown) => { state[index] = value }]
    },
    useRouter: () => ({ push() {} }),
    useXGUITheme: () => ({ colors: {} }),
    useRTCModuleActions: () => enabled ? { openMeetings: (mode: string) => launches.push(mode) } : null,
    AppHeader: "header", XGUIPopoverMenu: "menu", XGUIActionSheet: "sheet",
    AddCircleIcon: "plus", AppIcon: "AppIcon",
    IconCirclePlus: "plus", IconVideo: "video", IconMessageCircleFilled: "chat", IconUserFilled: "user", IconZoomScanFilled: "scan",
  })
  const render = () => {
    cursor = 0
    return exports.render({ title: "消息" }).props.children
  }
  let [, menu, sheet] = render()
  assert.equal(menu.props.items.filter((item: any) => item.label.includes("会议")).length, 1)
  assert.equal(menu.props.items[0].label, "发起会议")
  menu.props.items[0].onPress()
  ;[, , sheet] = render()
  assert.equal(sheet.props.open, true)
  assert.deepEqual(Array.from(sheet.props.actions, (action: any) => action.label), ["视频会议", "语音会议"])
  assert.equal(sheet.props.cancelLabel, "取消")
  assert.equal(launches.length, 0)
  sheet.props.onOpenChange(false)
  ;[, , sheet] = render()
  assert.equal(sheet.props.open, false)
  assert.equal(launches.length, 0)
  for (const action of sheet.props.actions) {
    assert.notEqual(action.deferUntilClosed, true, "launch must not wait for the sheet closing animation")
    action.onPress()
  }
  assert.deepEqual(launches, ["video", "audio"])
  enabled = false
  ;[, menu] = render()
  assert.equal(menu.props.items.some((item: any) => item.label.includes("会议")), false)
})
