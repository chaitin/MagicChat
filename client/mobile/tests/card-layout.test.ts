import { normalizeClientMessageBody } from "../src/data/messages/message-normalizer.ts"
import { documentCardPresentation } from "../../shared/resource-card.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { cardSummary } from "../../shared/card-summary.ts"
import { parseTaskLink } from "../../shared/task-links.ts"
import { parseContactLink } from "../../shared/contact-links.ts"

const source = readFileSync(
  new URL("../src/features/conversation/messages/message-body.tsx", import.meta.url),
  "utf8",
)
const ast = ts.createSourceFile("body.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const fn = ast.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === "MessageLinkCard",
)!
const js = ts.transpileModule("export " + fn.getText(ast), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
  },
}).outputText
const exports = {} as any
runInNewContext(js, {
  exports,
  cardSummary,
  documentCardPresentation,
  ResourceCardContent: "ResourceCardContent",
  parseTaskLink,
  parseContactLink,
  useXGUITheme: () => ({
    colors: { textPrimary: "#111", textSecondary: "#888" },
  }),
  useRef: (current: any) => ({ current }),
  Pressable: "Pressable",
  View: "View",
  Text: "Text",
  MessageContentIcon: "Icon",
  React: {
    createElement: (type: any, props: any, ...children: any[]) => ({
      type,
      props: { ...props, children },
    }),
  },
})
function nodes(n: any): any[] {
  if (Array.isArray(n)) return n.flatMap(nodes)
  return n && typeof n === "object" ? [n, ...nodes(n.props?.children)] : []
}
const id = "550e8400-e29b-41d4-a716-446655440000"
function render(url: string, description: string, onPress = () => {}, onLongPress = () => {}) {
  return exports.MessageLinkCard({
    url,
    description,
    title: "标题",
    onPress,
    onLongPress,
  })
}
test("任务新旧协议使用任务图标及状态、DotIcon和优先级", () => {
  for (const url of ["jiying://task/" + id + "/" + id, "/projects/" + id + "?taskId=" + id]) {
    const root = render(url, "状态: 进行中\n优先级: 高优先级\n负责人: 张三")
    const all = nodes(root)
    assert.equal(root.props.style.flexDirection, "row")
    assert.ok(all.some((n) => n.props?.kind === "task"))
    assert.ok(all.some((n) => n.props?.kind === "dot"))
    for (const text of ["进行中", "高优先级"])
      assert.ok(
        all.some(
          (n) => n.type === "Text" && n.props.children[0] === text && n.props.numberOfLines === 1,
        ),
      )
    assert.ok(!all.some((n) => n.props?.children?.includes("张三")))
  }
  const old = nodes(render("jiying://task/" + id + "/" + id, "状态: 待办"))
  assert.ok(!old.some((n) => n.props?.kind === "dot"))
})
test("联系人摘要优先级和应用空说明均为单行", () => {
  for (const [description, expected] of [
    ["邮箱: a@test.com\n手机号: 123\n昵称: 小王\n姓名: 王明", "a@test.com"],
    ["手机号: 123\n昵称: 小王\n姓名: 王明", "123"],
    ["昵称: 小王\n姓名: 王明", "小王"],
    ["姓名: 王明", "王明"],
  ]) {
    const all = nodes(render("jiying://contact/" + id, description))
    assert.ok(all.some((n) => n.props?.kind === "contact"))
    assert.ok(
      all.some(
        (n) => n.type === "Text" && n.props.children[0] === expected && n.props.numberOfLines === 1,
      ),
    )
  }
  assert.ok(
    nodes(render("jiying://app/" + id, " ")).some((n) => n.props?.children?.[0] === "暂无说明"),
  )
  assert.ok(
    nodes(render("jiying://group/" + id, "2 位成员")).some(
      (n) => n.props?.children?.[0] === "2 位成员",
    ),
  )
})
test("普通卡片保留原版宽度、间距、文字样式，长按不误触导航", () => {
  let opened = 0, menus = 0
  const root = render("https://example.test", "普通说明", () => opened++, () => menus++)
  assert.equal(root.props.style.width, "100%")
  assert.equal(root.props.style.gap, 8)
  assert.equal(root.props.style.flexDirection, "column")
  const all = nodes(root)
  assert.ok(!all.some(node => node.type === "Icon"))
  const [title, description] = all.filter(node => node.type === "Text")
  assert.equal(title.props.numberOfLines, undefined)
  assert.deepEqual({ ...title.props.style }, { color: "#111", fontSize: 15, fontWeight: "500", lineHeight: 23 })
  assert.equal(description.props.numberOfLines, 3)
  assert.equal(description.props.style.color, "#888")
  root.props.onPressIn()
  root.props.onLongPress()
  root.props.onPress()
  assert.equal(menus, 1)
  assert.equal(opened, 0)
  root.props.onPressIn()
  root.props.onPress()
  assert.equal(opened, 1)
})

test("长按菜单不误触导航，普通卡片仍显示三行", () => {
  let presses = 0,
    longs = 0
  const root = render(
    "jiying://contact/" + id,
    "说明",
    () => presses++,
    () => longs++,
  )
  root.props.onPressIn()
  root.props.onLongPress()
  root.props.onPress()
  assert.equal(longs, 1)
  assert.equal(presses, 0)
  root.props.onPressIn()
  root.props.onPress()
  assert.equal(presses, 1)
  const generic = render("https://example.test", "普通说明")
  assert.ok(nodes(generic).some((n) => n.type === "Text" && n.props.numberOfLines === 3))
})

test("文档卡片保留来源类型和打开、长按行为", () => {
  let opened=0,held=0
  const normalized=normalizeClientMessageBody({type:"card",url:"/documents/external/docs/budget",description:"在线表格",title:"年度预算",format:"xlsx",source:"native"})
  assert.equal(normalized.type,"card")
  const root=exports.MessageLinkCard({...normalized,onPress:()=>opened++,onLongPress:()=>held++})
  const card=nodes(root).find(n=>n.type==="ResourceCardContent")
  assert.equal(card.props.presentation.label,"在线表格")
  assert.equal(card.props.presentation.icon,"table")
  root.props.onPressIn();root.props.onLongPress();root.props.onPress()
  assert.equal(held,1);assert.equal(opened,0)
  root.props.onPressIn();root.props.onPress();assert.equal(opened,1)
})
