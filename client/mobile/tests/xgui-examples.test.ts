import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { xguiColors } from "../src/xgui/theme/colors.ts"

const root = new URL("../src/features/debug/xgui/", import.meta.url)
const read = (file: string) => readFileSync(new URL(file, root), "utf8")
const exportsFile = ts.createSourceFile("index.ts", read("../../../xgui/index.ts"), ts.ScriptTarget.Latest)
const components = exportsFile.statements.flatMap(node =>
  ts.isExportDeclaration(node) && !node.isTypeOnly && node.exportClause && ts.isNamedExports(node.exportClause)
    ? node.exportClause.elements.filter(item => !item.isTypeOnly && item.name.text.startsWith("XGUI")).map(item => item.name.text)
    : [],
)

// 使用实际路由和演示组件，只替换原生控件、导航与 Hook 运行环境。
function harness() {
  let component = "", path = "", cursor = 0
  const slots: any[] = []
  const nodes: { type: string; props: any }[] = []
  const toasts: any[] = []
  const jsx = (type: any, props: any) => {
    if (typeof type === "function") return type(props)
    assert.ok(type, "演示页引用了未导出的组件")
    nodes.push({ type, props })
    return props.children
  }
  const modules: Record<string, any> = {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    react: {
      useState(initial: any) {
        const index = cursor++
        if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial
        return [slots[index], (next: any) => { slots[index] = typeof next === "function" ? next(slots[index]) : next }]
      },
      useRef: (current: unknown) => ({ current }), useEffect() {},
    },
    "expo-router": {
      useRouter: () => ({ push: (target: string) => { path = target }, canGoBack: () => false, replace: (target: string) => { path = target } }),
      useLocalSearchParams: () => ({ component }), Redirect: "Redirect",
    },
    "expo-linking": { createURL: (target: string) => target },
    "react-native": { View: "View", ScrollView: "ScrollView", Pressable: "Pressable", Image: { resolveAssetSource: (uri: string) => ({ uri }) } },
    "@/components/mi-sans-text": { Text: "Text" },
    "@/components/icons/app-icon": { AppIcon: "AppIcon" },
    "@/components/icons/icon-metrics": { iconSizes: { chevron: 16 } },
    "@/components/navigation/app-header": { AppHeader: "Header" },
    "@/components/layout/keyboard-aware-screen": { KeyboardAwareScreen: "Screen" },
    "@/xgui": {
      ...Object.fromEntries(components.map(name => [name, name])),
      useXGUITheme: () => ({ colors: xguiColors.dark }),
      useXGUIToast: () => ({ show: (toast: unknown) => toasts.push(toast) }),
    },
  }
  function load(id: string): any {
    if (id in modules) return modules[id]
    if (id.startsWith("@hugeicons/core-free-icons/dist/esm/")) return {}
    if (id.endsWith(".png")) {
      assert.ok(existsSync(new URL(id, root)))
      return id
    }
    assert.ok(id.startsWith("./"), "意外依赖：" + id)
    const js = ts.transpileModule(read(id + ".tsx"), {
      fileName: id + ".tsx",
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText
    modules[id] = {}
    runInNewContext(js, { exports: modules[id], require: load })
    return modules[id]
  }
  const catalog = load("./catalog")
  function render(next = component) {
    if (next !== component) slots.length = 0
    component = next
    nodes.length = cursor = 0
    if (component) catalog.ComponentExample()
    else catalog.ComponentDirectory()
  }
  const all = (type: string) => nodes.filter(node => node.type === type).map(node => node.props)
  return { render, all, first: (type: string) => all(type)[0], path: () => path, toasts }
}

test("五组目录逐项进入独立页面，覆盖 XGUI 公开组件，未知页面退回目录", () => {
  const ui = harness()
  ui.render()
  assert.equal(ui.all("XGUIList").length, 5)
  const links = ui.all("XGUIListItem")
  const paths = new Set<string>()
  const seen = new Set<string>()
  for (const link of links) {
    link.onPress()
    const path = ui.path()
    assert.match(path, /^\/debug\/xgui\/[a-z-]+$/)
    paths.add(path)
    ui.render(path.split("/").at(-1))
    assert.equal(ui.first("Header").title, link.title)
    assert.equal(ui.first("Screen").edges.includes("bottom"), link.value !== "Tabbar")
    if (link.value === "Gallery") {
      ui.first("Pressable").onPress()
      ui.render()
    }
    if (link.value === "Toast") {
      for (const row of ui.all("XGUIListItem")) row.onPress?.()
      assert.deepEqual(ui.toasts.map(item => item.type), ["text", "success", "error", "loading"])
      seen.add("XGUIToastProvider")
    } else assert.ok(ui.first("XGUI" + link.value), path)
    for (const name of components) if (ui.first(name)) seen.add(name)
    ui.first("Header").onBackPress()
    assert.equal(ui.path(), "/debug/xgui")
  }
  assert.equal(paths.size, links.length)
  assert.equal(paths.size, 21)
  assert.deepEqual(seen, new Set(components))
  ui.render("unknown")
  assert.equal(ui.first("Redirect").href, "/debug/xgui")
})

test("搜索可取消，选择器取消不写回，确认才更新示例", () => {
  const { render, first } = harness()
  render("search-bar")
  first("XGUIFilledSearchBar").onPress()
  render()
  first("XGUIFilledSearchBar").onChangeText("无结果")
  render()
  assert.equal(first("XGUIListItem").title, "没有匹配的标题")
  first("XGUIFilledSearchBar").onCancel()
  render()
  assert.equal(first("XGUIListItem").title, "春日来信")
  render("picker")
  first("XGUIListItem").onPress()
  render()
  first("XGUIPicker").onChange(["花茶"])
  first("XGUIPicker").onOpenChange(false)
  render()
  assert.equal(first("XGUIListItem").value, "绿茶")
  first("XGUIListItem").onPress()
  render()
  assert.equal(first("XGUIPicker").value[0], "绿茶")
  first("XGUIPicker").onConfirm(["花茶"])
  render()
  assert.equal(first("XGUIListItem").value, "花茶")
})

test("危险操作可取消，预览使用本地图片并能切换和关闭", () => {
  const { render, first, all } = harness()
  render("dialog")
  all("XGUIListItem")[2].onPress()
  render()
  assert.equal(first("XGUIDialog").actions[1].variant, "destructive")
  first("XGUIDialog").actions[0].onPress()
  render()
  assert.equal(first("XGUIDialog").open, false)
  render("gallery")
  first("Pressable").onPress()
  render()
  const initial = first("XGUIGallery").source.uri
  first("XGUIGallery").onSwipeLeft()
  render()
  assert.notEqual(first("XGUIGallery").source.uri, initial)
  first("XGUIGallery").onSave()
  render()
  first("XGUIGallery").onOpenChange(false)
  render()
  assert.equal(first("XGUIGallery"), undefined)
})
