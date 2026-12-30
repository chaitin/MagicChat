import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { parseContactLink } from "../../shared/contact-links.ts"
import { iconSizes, iconStroke } from "../src/components/icons/icon-metrics.ts"

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")

test("分享名片渲染StudentCardIcon，并与发消息图标的大小、颜色和线宽一致", async () => {
  const { default: StudentCardIcon } = await import("@hugeicons/core-free-icons/dist/esm/StudentCardIcon")
  const code = source("components/icons/app-icon.tsx") + "\n" + source("features/entity-details/namecard-item.tsx")
  const ast = ts.createSourceFile("action.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const components = ast.statements.filter(ts.isFunctionDeclaration).map(node => node.getText(ast))
  const compiled = ts.transpileModule(components.join("\n"), {
    fileName: "action.tsx",
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  }).outputText
  type Element = { type: string; props: Record<string, unknown>; children: Element[] }
  const exports = {} as { NamecardItem: (input: unknown) => Element; AppIcon: (props: unknown) => Element }
  runInNewContext(compiled, {
    exports, iconSizes, iconStroke, StudentCardIcon, Svg: "Svg", Path: "Path", XGUIListItem: "XGUIListItem",
    React: { Fragment: "Fragment", createElement: (type: string, props: Record<string, unknown>, ...children: Element[]) => ({ type, props, children }) },
    useAuthenticatedSession: () => ({}), useAuth: () => ({ generation: 1 }), useRouter: () => ({ push() {} }),
    useXGUIToast: () => ({}), useXGUITheme: () => ({ colors: { link: "#123456" } }),
    useState: (value: unknown) => [value, () => {}], useRef: (value: unknown) => ({ current: value }), useEffect: () => {},
  })
  const onPress = () => {}
  const row = exports.NamecardItem({ onPress })
  assert.equal(row.props.onPress, onPress)
  assert.equal(row.props.title, "分享名片")
  const leading = row.props.leading as Element
  assert.equal(leading.type, exports.AppIcon)
  const icon = exports.AppIcon(leading.props)
  assert.equal(icon.type, "Svg")
  assert.equal(icon.props.width, 24)
  assert.equal(icon.props.height, 24)
  assert.equal(icon.props.accessible, false)
  const paths = icon.children[0] as unknown as Element[]
  assert.equal(paths.length, StudentCardIcon.length)
  paths.forEach((path, index) => {
    assert.equal(path.props.d, StudentCardIcon[index][1].d)
    assert.equal(path.props.stroke, "#123456")
    assert.equal(path.props.strokeWidth, iconStroke.normal)
  })
})

test("三类消息气泡名片进入资料导航，不交给操作系统打开", () => {
  const id = "550e8400-e29b-41d4-a716-446655440000"
  assert.deepEqual(parseContactLink(`jiying://contact/${id}`), { type: "user", id })
  assert.deepEqual(parseContactLink(`jiying://app/${id}`), { type: "app", id })
  assert.deepEqual(parseContactLink(`jiying://group/${id}`), { type: "group", id })
  const body = source("features/conversation/messages/message-body.tsx")
  assert.match(body, /parseContactLink\(body.url\)[\s\S]*?if \(target\) onMentionPress\(target\)/)
})

test("分享名片位于主操作上方，传递当前资料实体和 SDK 会话", () => {
  const profile = source("features/contacts/directory/directory-profile.tsx")
  assert.match(profile, /<NamecardItem[\s\S]*?<\/XGUIList>[\s\S]*?<SDKSendPicker[\s\S]*?<EntityDetailAction/)
  assert.match(profile, /session=\{session\}[\s\S]*?purpose: "namecard", entity: \{ type: profile.type, id: profile.id \}/)
  assert.match(source("features/entity-details/namecard-item.tsx"), /accessibilityLabel="分享名片"/)
})
