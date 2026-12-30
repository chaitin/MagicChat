import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"
import { runInNewContext } from "node:vm"
import { createElement, type ComponentType } from "react"
import MarkdownIt from "markdown-it"
import * as mentions from "../src/domain/messages/message-mentions.ts"
import ts from "typescript"
import { markdownExamples } from "../src/features/debug/markdown-examples.ts"
import { xguiColors } from "../src/xgui/theme/colors.ts"

const load = createRequire(import.meta.url)
const { renderToStaticMarkup } = load("react-dom/server")
const src = (path: string) => new URL("../src/" + path, import.meta.url)
const children = (props: any) => props.children
const empty = () => null

function component(path: string, modules: Record<string, unknown>) {
  const js = ts.transpileModule(readFileSync(src(path + ".tsx"), "utf8"), {
    fileName: path + ".tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports: Record<string, ComponentType<any>> = {}
  runInNewContext(js, { exports, URL, require(id: string) {
    if (id in modules) return modules[id]
    if (id === "react" || id === "react/jsx-runtime") return load(id)
    if (id.startsWith("@hugeicons/core-free-icons/dist/esm/")) return {}
    throw Error("未声明的依赖：" + id)
  } })
  return exports
}

test("我页只在长按调试 3 秒后进入，子页仍然单击打开", () => {
  const paths: string[] = []
  const items = new Map<string, any>()
  let detector: any, scrollWaitFor: unknown
  const hold = {
    enabled: (value: boolean) => { assert.equal(value, true); return hold },
    minDuration: (value: number) => { assert.equal(value, 3_000); return hold },
    maxDistance: (value: number) => { assert.equal(value, 20); return hold },
    runOnJS: (value: boolean) => { assert.equal(value, true); return hold },
    onStart: (fn: () => void) => { activate = fn; return hold },
  }
  let activate!: () => void
  const native = {
    AppState: { currentState: "active" },
    View: children,
    Pressable: (props: any) => { items.set(props.accessibilityLabel, props); return null },
    StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
  }
  const theme = { useXGUITheme: () => ({ colors: xguiColors.light }) }
  const list = component("xgui/components/xgui-list", {
    "react-native": native,
    "@/components/mi-sans-text": { Text: children },
    "@/components/icons/icon-metrics": { iconSizes: {}, iconStroke: {} },
    "@/xgui/theme/use-xgui-theme": theme,
  })
  const modules = {
    "expo-router": { useRouter: () => ({ push: (href: string) => paths.push(href) }), useIsFocused: () => true },
    "react-native-gesture-handler": {
      Gesture: { LongPress: () => hold },
      GestureDetector: (props: any) => { detector = props; return props.children },
    },
    "react-native": native,
    "@/components/icons/app-icon": { AppIcon: empty },
    "@/components/icons/icon-metrics": { iconSizes: {} },
    "@/components/mi-sans-text": { Text: children },
    "@/components/avatar/app-avatar": { AppAvatar: empty },
    "@/components/layout/keyboard-aware-screen": {
      KeyboardAwareScreen: (props: any) => { scrollWaitFor = props.waitForGesture; return props.children },
    },
    "@/components/navigation/app-header": { AppHeader: empty },
    "@/config/app-config": { appConfig: {} },
    "@/features/updates/app-update-dialog": { AppUpdateDialog: empty },
    "@/features/updates/use-app-update": { useAppUpdate: () => ({ status: "idle", installedVersion: {} }) },
    "@/providers/app-theme-provider": { useAppTheme: () => ({ preference: "system" }) },
    "@/providers/sdk-workspace": { useSessionScope: () => ({ session: {} }) },
    "@/xgui": {
      ...theme, ...list, useXGUIToast: empty,
      XGUIActionSheet: empty, XGUIPicker: empty,
    },
  }
  const { SettingsView } = component("features/me/settings-view", modules)
  renderToStaticMarkup(createElement(SettingsView, { session: {} }))
  assert.ok(items.has("调试"))
  assert.ok(!items.has("调试入口") && !items.has("Markdown 对照") && !items.has("Markdown 排版"))
  const debug = items.get("调试")
  assert.equal(detector?.gesture, hold)
  assert.equal(detector.children.props.accessibilityLabel, "调试")
  assert.equal(scrollWaitFor, hold)
  assert.equal(debug.onLongPress, undefined)
  assert.equal(debug.onPress, undefined)
  assert.equal(debug.onPressIn, undefined)
  assert.equal(detector.children.props.children.props.value, undefined)
  native.AppState.currentState = "background"
  activate()
  native.AppState.currentState = "active"
  assert.deepEqual(paths, [])
  activate()
  assert.deepEqual(paths, ["/debug"])

  items.clear()
  const { default: Debug } = component("app/(app)/debug", {
    "@/navigation/runtime-route": component("navigation/runtime-route", modules),
    "@/features/debug/debug-list": component("features/debug/debug-list", modules),
  })
  renderToStaticMarkup(createElement(Debug))
  const titles = [...items.keys()]
  assert.ok(titles.includes("主题配色"))
  assert.equal(titles[titles.indexOf("主题配色") + 1], "Markdown 排版")
  assert.equal(items.get("主题配色").delayLongPress, undefined)
  items.get("Markdown 排版").onPress()
  assert.deepEqual(paths, ["/debug", "/debug/markdown-layout"])
  items.get("XGUI 组件").onPress()
  assert.equal(paths.at(-1), "/debug/xgui")
})

test("排版页只在登录后挂载，不再注册旧对照路由", () => {
  const layout = readFileSync(src("app/(app)/_layout.tsx"), "utf8")
  assert.match(layout, /name="debug\/markdown-layout"/)
  assert.doesNotMatch(layout, /name="debug\/markdown"/)
  assert.equal(existsSync(src("app/(app)/debug/markdown.tsx")), false)
  let session: object | null = null
  const { default: Route } = component("app/(app)/debug/markdown-layout", {
    "@/navigation/runtime-route": component("navigation/runtime-route", {
      "@/providers/sdk-workspace": { useSessionScope: () => ({ session }) },
    }),
    "@/features/debug/markdown-layout": { MarkdownLayout: () => "已挂载" },
  })
  assert.equal(renderToStaticMarkup(createElement(Route)), "")
  session = {}
  assert.equal(renderToStaticMarkup(createElement(Route)), "已挂载")
})

test("示例使用稳定编号，覆盖常用 Markdown 语法且不加载外部内容", () => {
  const parser = new MarkdownIt()
  assert.equal(new Set(markdownExamples.map(item => item.id)).size, markdownExamples.length)
  const tokens = markdownExamples.flatMap(({ content }) => parser.parse(content, {})).flatMap(t => [t, ...(t.children ?? [])])
  for (const type of ["heading_open", "strong_open", "em_open", "s_open", "code_inline", "fence", "blockquote_open",
    "ordered_list_open", "bullet_list_open", "table_open", "softbreak", "hardbreak", "hr"]) {
    assert.ok(tokens.some(t => t.type === type), type)
  }
  assert.ok(!tokens.some(t => t.type === "image" || t.type === "link_open" || (t.type === "text" && t.content.includes("**"))))
  assert.ok(markdownExamples.some(item => item.content.includes("- [x]") && item.content.includes("- [ ]")))
  assert.ok(markdownExamples.some(item => item.content.includes("$$")))
  assert.ok(markdownExamples.some(item => item.content.includes("==记得补水==")))
})

test("代码示例覆盖六种语言，前有场景、后有结果，还能在一条消息里展示多个代码块", () => {
  const parser = new MarkdownIt({ linkify: true })
  const languages = new Set<string>()
  let multiBlock = 0
  for (const { title, content } of markdownExamples) {
    const tokens = parser.parse(content, {})
    const fences = tokens.filter(t => t.type === "fence")
    if (!fences.length) continue
    const before = tokens.slice(0, tokens.indexOf(fences[0]))
    const after = tokens.slice(tokens.lastIndexOf(fences[fences.length - 1]) + 1)
    assert.ok(before.some(t => t.type === "inline" && t.content.trim()), title + " 缺少说明")
    assert.ok(after.some(t => t.type === "inline" && t.content.trim()), title + " 缺少结果")
    assert.ok(tokens.some(t => ["blockquote_open", "table_open", "ordered_list_open", "bullet_list_open"].includes(t.type)), title)
    if (fences.length > 1) multiBlock++
    for (const fence of fences) {
      languages.add(fence.info.trim())
      if (fence.info.trim() === "json") assert.doesNotThrow(() => JSON.parse(fence.content), title)
    }
  }
  assert.ok(markdownExamples.length >= 24)
  assert.ok(multiBlock >= 2)
  for (const lang of ["typescript", "javascript", "json", "python", "go", "bash"]) assert.ok(languages.has(lang), lang)
})

const platform = {
  "expo-router": { useRouter: () => ({ push: () => assert.fail("本地示例不应跳转") }) },
  "react-native": { Linking: { openURL: () => assert.fail("本地示例不应打开链接") } },
  "@/navigation/image-preview": { buildUrlImagePreviewHref: (url: string) => url },
  "@/domain/messages/message-mentions": mentions,
}

test("长按代码和表格单元格直接选字，不出现整块复制弹框或工具栏", () => {
  let block: any
  const { default: Preview } = component("features/conversation/messages/enriched-markdown", {
    ...platform,
    "@/xgui": {
      useXGUITheme: () => ({ colors: xguiColors.light, colorScheme: "light" }),
    },
    "react-native-enriched-markdown": { EnrichedMarkdownText: (props: any) => { block = props; return null } },
  })
  const example = markdownExamples.find(item => item.id === "default-value")!
  renderToStaticMarkup(createElement(Preview, { content: example.content, currentUserId: "", serverUrl: "" }))
  assert.equal(block.enableCodeBlockWrapToggle, false)
  assert.equal(block.enableBlockContextMenu, false)
  assert.equal(block.selectable, true)
  assert.equal(block.onCopyPress, undefined)
  assert.equal(block.selectionMenuConfig.copy.label, "复制")
  assert.equal(block.selectionMenuConfig.copyAsMarkdown.enabled, false)
  const library = new URL("../node_modules/react-native-enriched-markdown/", import.meta.url)
  const android = readFileSync(new URL("android/src/main/java/com/swmansion/enriched/markdown/segments/CodeBlockContainerView.kt", library), "utf8")
  assert.doesNotMatch(android, /headerHeight|addView\((languageView|copyButton|wrapButton)|dividerPaint/)
  assert.match(android, /CodeBlockHighlighter\.highlight/)
  assert.match(android, /setTextIsSelectable\(selectable\)/)
  const segments = new URL("android/src/main/java/com/swmansion/enriched/markdown/segments/", library)
  const table = readFileSync(new URL("TableContainerView.kt", segments), "utf8")
  const creators = readFileSync(new URL("SegmentViewCreators.kt", segments), "utf8")
  assert.match(table, /setTextIsSelectable\(selectable\)/)
  assert.match(table, /LinkLongPressMovementMethod\.createInstance\(\)/)
  for (const kind of ["CodeBlock", "Table"]) {
    assert.ok(creators.includes(kind + "ContainerView(config.context, config.style, config.selectable"))
  }
  assert.match(android, /scrollView\.layout\(borderW, 0,/)
  const ios = readFileSync(new URL("ios/segments/ENRMCodeBlockContainerView.m", library), "utf8")
  assert.doesNotMatch(ios, /_copyButton = \[UIButton/)
  assert.match(ios, /if \(headerH == 0\) return/)
  for (const file of ["ENRMCodeBlockContainerView.m", "ENRMTableIOSGridView.m"]) {
    const native = readFileSync(new URL("ios/segments/" + file, library), "utf8")
    assert.match(native, /\.editable = NO/)
    assert.match(native, /\.selectable = YES/)
  }
})

test("原生 Markdown 原样渲染消息，保留提及、消息操作、链接与图片预览的安全边界", () => {
  const actions: unknown[] = []
  const { default: Preview } = component("features/conversation/messages/enriched-markdown", {
    ...platform,
    "expo-router": { useRouter: () => ({ push: (path: string) => actions.push(path) }) },
    "react-native": { Linking: { openURL: async (href: string) => actions.push(href) } },
    "@/xgui": { useXGUITheme: () => ({ colors: xguiColors.dark, colorScheme: "dark" }), useXGUIToast: () => ({ show: empty }) },
    "react-native-enriched-markdown": { EnrichedMarkdownText: (props: any) => { native = props; return null } },
  })
  const id = "12345678-1234-1234-1234-123456789abc"
  const token = "{(@user/" + id + ")}"
  const content = "**" + token + "** 和 {(@user/all)}；`" + token + "`\n\n![图](/preview.png)"
  let native: any
  function draw(selectable: boolean) {
    renderToStaticMarkup(createElement(Preview, {
      content, selectable, serverUrl: "https://server.invalid", currentUserId: id,
      resolveMentionLabel: () => "小满 [标签]", onMentionPress: (target: any) => actions.push(target.id),
      onMessageMenu: () => actions.push("菜单"),
    }))
  }
  draw(true)
  assert.equal(native.markdown, content)
  assert.equal(native.linkRecognition.inlineCode, undefined)
  const pattern = Object.keys(native.markdownStyle.linkVariants).find(p => new RegExp(p).test(token))!
  assert.equal(native.markdownStyle.linkVariants[pattern].pill.label, "@小满 [标签]")
  assert.equal(native.markdownStyle.linkVariants[pattern].color, xguiColors.dark.orange)
  assert.equal(native.contextMenuItems.length, 1)
  assert.equal(native.contextMenuItems[0].text, "消息操作")
  native.contextMenuItems[0].onPress({})
  native.onLinkPress({ url: token })
  native.onLinkPress({ url: "{(@user/all)}" })
  native.onLinkPress({ url: "/path" })
  native.onLinkPress({ url: "javascript:alert(1)" })
  native.onImagePress({ url: "file:///private" })
  native.onImagePress({ url: "/preview.png" })
  assert.equal(native.resolveImageSource({ url: "/preview.png" }).uri, "https://server.invalid/preview.png")
  assert.equal(native.resolveImageSource({ url: "data:text/plain,no" }).uri, "")
  assert.deepEqual(actions, ["菜单", id, "https://server.invalid/path", "https://server.invalid/preview.png"])
  draw(false)
  assert.equal(native.selectable, false)
  assert.equal(native.enableBlockContextMenu, false)
  assert.equal(native.contextMenuItems, undefined)
})

test("每段默认渲染；并行切换、滚出再挂载和返回都不串段", async () => {
  let scheme: "light" | "dark" = "light"
  const theme = { useXGUITheme: () => ({ colors: xguiColors[scheme], colorScheme: scheme }) }
  let preview: string | undefined
  let source: string | undefined
  let header: any
  let visible = 0
  let saved: any
  const tabs = new Map<string, any>()
  const paths: string[] = []
  const router = { canGoBack: () => paths.length > 0, back: () => paths.push("返回"), replace: (href: string) => paths.push(href) }
  const renderer = component("features/conversation/messages/enriched-markdown", {
    ...platform,
    "@/xgui": { ...theme, useXGUIToast: () => ({ show: () => assert.fail("切换示例不应触发复制提示") }) },
    "react-native-enriched-markdown": { EnrichedMarkdownText: (props: any) => {
      const styles = props.markdownStyle
      assert.ok(props.selectable && props.md4cFlags.latexMath && props.md4cFlags.highlight)
      assert.equal(props.flavor, "github")
      assert.equal(props.textBreakStrategy, "highQuality")
      assert.equal(styles.list.gapWidth, 8)
      assert.equal(styles.list.itemSpacing, 4)
      assert.equal(styles.list.lineHeight, 23)
      assert.equal(styles.code.fontFamily, "JetBrainsMono")
      assert.equal(styles.code.marginHorizontal, 2)
      assert.equal(styles.code.paddingHorizontal, 4)
      assert.equal(styles.codeBlock.padding, 12)
      assert.equal(styles.codeBlock.marginHorizontal, undefined)
      assert.equal(styles.codeBlock.paddingHorizontal, undefined)
      assert.equal(styles.strikethrough.color, xguiColors[scheme].textSecondary)
      assert.equal(styles.paragraph.fontSize, 15)
      assert.equal(styles.paragraph.lineHeight, 23)
      assert.equal(styles.paragraph.marginBottom, 16)
      assert.equal(styles.thematicBreak.marginTop, 20)
      assert.equal(styles.thematicBreak.marginBottom, 20)
      assert.equal(styles.math.marginBottom, 8)
      assert.ok(styles.math.padding < 8)
      assert.equal(styles.table.borderRadius, 4)
      assert.equal(styles.table.borderWidth, 0.5)
      assert.equal(styles.table.cellPaddingHorizontal, 8)
      assert.equal(styles.table.cellPaddingVertical, 12)
      assert.equal(props.enableTaskListItemToggle, false)
      assert.equal(props.enableLinkPreview, false)
      assert.equal(props.resolveImageSource({ url: "https://example.invalid/image" }).uri, "")
      assert.equal(props.contextMenuItems, undefined)
      preview = props.markdown
      return null
    } },
  })
  const { MarkdownLayout } = component("features/debug/markdown-layout", {
    react: { ...load("react"), useState: (initial: any) => {
      saved ??= initial
      return [saved, (next: any) => { saved = typeof next === "function" ? next(saved) : next }]
    } },
    "expo-router": { useRouter: () => router },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 16 }) },
    "react-native": {
      View: children, StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
      Pressable: (props: any) => { tabs.set(props.accessibilityLabel, props); return props.children({ pressed: false }) },
      FlatList: ({ data, renderItem, keyExtractor }: any) => {
        const item = data[visible]
        assert.equal(keyExtractor(item, visible), item.id)
        return renderItem({ item, index: visible })
      },
    },
    "@/components/mi-sans-text": { Text: (props: any) => {
      if (props.selectable) source = props.children
      return null
    } },
    "@/components/navigation/app-header": { AppHeader: (props: any) => { header = props; return null } },
    "@/xgui": theme,
    "@/features/conversation/messages/markdown-message": component("features/conversation/messages/markdown-message", {
      "./enriched-markdown": renderer,
      "./markdown-fallback": { MarkdownFallback: () => assert.fail("正常渲染不应降级") },
      "@/components/mi-sans-text": { Text: empty }, "@/xgui": theme,
    }),
    "./markdown-examples": { markdownExamples },
  })

  // 每次只挂载一个可见项，模拟列表回收。保留页面的状态，不保留卡片实例。
  async function draw(index: number, raw = false) {
    visible = index
    tabs.clear()
    preview = source = undefined
    const stream = await load("react-dom/server").renderToReadableStream(createElement(MarkdownLayout))
    await stream.allReady
    await new Response(stream).text()
    const { title, content } = markdownExamples[index]
    const original = tabs.get(title + "，原文")
    const rendered = tabs.get(title + "，渲染")
    assert.equal(original.accessibilityState.selected, raw)
    assert.equal(rendered.accessibilityState.selected, !raw)
    assert.equal(raw ? source : preview, content)
    if (raw) assert.equal(preview, undefined)
    return { original: original.onPress, rendered: rendered.onPress }
  }
  for (let i = 0; i < markdownExamples.length; i++) await draw(i)
  const a = await draw(0)
  const b = await draw(1)
  a.original()
  b.original()
  await draw(0, true)
  await draw(markdownExamples.length - 1)
  scheme = "dark"
  ;(await draw(1, true)).rendered()
  await draw(1)
  await draw(0, true)
  for (let i = 2; i < markdownExamples.length; i++) {
    const card = await draw(i)
    card.original()
    const raw = await draw(i, true)
    raw.rendered()
    await draw(i)
  }
  assert.equal(header.title, "Markdown 排版")
  header.onBackPress()
  header.onBackPress()
  assert.deepEqual(paths, ["/debug", "返回"])
})
