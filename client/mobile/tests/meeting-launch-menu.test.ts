import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

const source = ts.createSourceFile("office.tsx", readFileSync(new URL("../src/features/projects/office-screen.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const screen = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "OfficeScreen")!
const code = ts.transpileModule(screen.getText(source) + "\nexports.render = OfficeScreen", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText

test("office opens meeting home beside document home and follows the module configuration", () => {
  const launches: unknown[] = [], routes: string[] = []
  let enabled = true
  const exports: any = {}
  runInNewContext(code, {
    exports,
    require: () => ({ jsx: (type: string, props: any) => ({ type, props }) }),
    useRouter: () => ({ push: (route: string) => routes.push(route) }),
    useXGUIToast: () => ({ show() {} }),
    useRTCModuleActions: () => enabled ? { openMeetings: (mode?: string) => launches.push(mode) } : null,
    OfficeView: "office",
  })
  let office = exports.render()
  assert.equal(office.props.meetingsEnabled, true)
  office.props.onEntry("documents")
  office.props.onEntry("meetings")
  assert.deepEqual(routes, ["/office/documents", "/office/meetings"])
  assert.deepEqual(launches, [], "the entry navigates to embedded meeting home without opening a popup")
  enabled = false
  office = exports.render()
  assert.equal(office.props.meetingsEnabled, false)
  office.props.onEntry("meetings")
  assert.equal(launches.length, 0)
})
