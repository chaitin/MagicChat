import * as uiMessages from "../src/adapters/sdk/ui-message.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import CheckIcon from "@hugeicons/core-free-icons/dist/esm/CheckIcon"
import test from "node:test"
import vm from "node:vm"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"

import { splitEmojiText } from "../src/components/emoji-text-runs.ts"
import { parseMessageMentionTemplate } from "../src/domain/messages/message-mentions.ts"
import { linkifyMessageText } from "../src/domain/messages/message-links.ts"

const require = createRequire(import.meta.url)

function flatten(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten))
  return style && typeof style === "object" ? style as Record<string, unknown> : {}
}

const renderedTexts: { allowFontScaling?: boolean }[] = []
function NativeText(props: { style?: unknown; children?: React.ReactNode; onPress?: unknown; allowFontScaling?: boolean }) {
  renderedTexts.push(props)
  const { style, children, onPress } = props
  const font = flatten(style)
  return React.createElement("span", {
    "data-font": font.fontFamily,
    "data-weight": font.fontWeight,
    "data-clickable": typeof onPress === "function" || undefined,
    "data-decoration": font.textDecorationLine,
  }, children)
}

// Execute the production TSX with real React; only platform hosts/navigation are replaced.
function loadComponent(path: string, overrides: Record<string, unknown>) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")
  const output = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  } }).outputText
  const module = { exports: {} as Record<string, React.ElementType> }
  const run = new vm.Script(`(function(require, exports, module) {${output}\n})`, { filename: path }).runInThisContext()
  run((name: string) => name === "@/core/ui-message" ? uiMessages : name in overrides ? overrides[name] : require(name), module.exports, module)
  return module.exports
}

const host = ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children)
let fontScale = 0.85
const native = {
  Platform: { OS: "android" },
  Text: NativeText,
  TextInput: NativeText,
  View: host,
  Pressable: host,
  ScrollView: host,
  Image: host,
  Linking: { openURL: () => Promise.resolve() },
  useWindowDimensions: () => ({ width: 360, scale: 3, fontScale }),
  StyleSheet: { flatten, create: (value: unknown) => value, hairlineWidth: 1 },
}
const theme = { useXGUITheme: () => ({ colors: { textPrimary: "black", textSecondary: "gray", link: "blue", orange: "orange" } }) }
const textModule = loadComponent("components/mi-sans-text.tsx", {
  "react-native": native,
  "./emoji-text-runs": { splitEmojiText },
  "@/native/android-emoji-font-fallback": { getInputFontFamily: () => undefined, attachInputEmojiFallback: () => undefined },
})
const mentions = loadComponent("features/conversation/messages/message-mention-text.tsx", {
  "react-native": native,
  "@/components/mi-sans-text": textModule,
  "@/domain/messages/message-mentions": { parseMessageMentionTemplate },
  "@/domain/messages/message-links": { linkifyMessageText },
  "@/xgui": theme,
})
const markdown = loadComponent("features/conversation/messages/markdown-fallback.tsx", {
  "react-native": native,
  "@/components/icons/app-icon": { AppIcon: host },
  "@hugeicons/core-free-icons/dist/esm/CheckIcon": CheckIcon,
  "expo-router": { useRouter: () => ({ push() {} }) },
  "@/components/mi-sans-text": textModule,
  "@/features/conversation/messages/message-mention-text": mentions,
  "@/navigation/image-preview": { buildUrlImagePreviewHref: () => "" },
  "@/xgui": theme,
})
const markdownMessage = loadComponent("features/conversation/messages/markdown-message.tsx", {
  "./markdown-fallback": markdown,
  "@/components/mi-sans-text": textModule,
  "@/xgui": theme,
})
const uiCard = loadComponent("features/conversation/messages/ui-message.tsx", {
  "react-native": native,
  "@/components/mi-sans-text": textModule,
  "@/xgui": theme,
  "./markdown-message": markdownMessage,
})
const mentionProps = { currentUserId: "", onMentionPress() {}, resolveMentionLabel: () => "测试🙂" }

for (const platform of ["android", "ios"]) {
  test(`${platform}: UI card and every Markdown text run support accessibility font scaling`, () => {
    native.Platform.OS = platform
    try {
      for (const scale of [1, 2]) {
        fontScale = scale
        renderedTexts.length = 0
        const fileId = "11111111-1111-4111-8111-111111111111"
        const content = "# 标题🙂\n\n正文 **粗体** *斜体* ~~删除~~ [链接](https://example.com) `代码`\n\n> 引用\n\n1. 有序列表\n\n- 无序列表\n\n```text\n代码块🙂\n```\n\n| 表头 |\n| --- |\n| 单元格 |"
        assert.ok(uiMessages.validateUIMarkdown(content))
        const html = renderToStaticMarkup(React.createElement(uiCard.UIMessageCard, {
          body: { type: "ui", version: 1, blocks: [
            { type: "text", text: "卡片正文🙂" }, { type: "markdown", text: content },
            { type: "link", title: "入口", url: "https://example.com", icon_file_id: fileId },
            { type: "button", title: "按钮", url: "https://example.com" },
            { type: "image", file_id: fileId, width: 100, height: 100, alt: "图片替代文字" },
            { type: "choice", title: "选择问题", selection: "single", options: [{ id: "a", label: "选项🙂" }, { id: "b", label: "其他选项" }] },
          ] },
          currentUserId: "me", messageId: "message", server: { id: "server", url: "https://example.com" },
          resourceStates: new Map(), onImagePress() {}, onSubmitChoice: async () => {},
          choice: { answer: [], status: "loading" },
        }))
        for (const text of ["卡片正文", "标题", "单元格", "代码块", "入口", "按钮", "图片替代文字", "选择问题", "选项", "正在同步选择", "提交选择"]) assert.ok(html.includes(text), text)
        assert.ok(renderedTexts.length > 20)
        assert.ok(renderedTexts.every(props => props.allowFontScaling === true), `fontScale=${scale}: UI content or a nested text run disabled scaling`)
        renderedTexts.length = 0
        renderToStaticMarkup(React.createElement(uiCard.UIMessageCard, {
          body: { type: "ui", version: 99, summary: "升级摘要", blocks: [] }, currentUserId: "me",
          server: { id: "server", url: "https://example.com" }, resourceStates: new Map(), onImagePress() {},
        }))
        assert.ok(renderedTexts.length > 0 && renderedTexts.every(props => props.allowFontScaling === true))
      }
    } finally {
      fontScale = 0.85
      native.Platform.OS = "android"
    }
  })
}

function assertEmojiFonts(html: string, values: string[]) {
  for (const value of values) assert.ok(html.includes(`data-font="JiyingEmoji" data-weight="normal">${value}</span>`), `Emoji ${value} missed its font: ${html}`)
}

test("共享文字及嵌套表情禁用系统字体缩放，保持指定字号", () => {
  const received: Record<string, unknown>[] = []
  const module = loadComponent("components/mi-sans-text.tsx", {
    "react-native": { ...native, Text: (props: Record<string, unknown>) => {
      received.push(props)
      return React.createElement("span", null, props.children as React.ReactNode)
    } },
    "./emoji-text-runs": { splitEmojiText },
    "@/native/android-emoji-font-fallback": { getInputFontFamily: () => undefined, attachInputEmojiFallback: () => undefined },
  })
  for (const allowFontScaling of [undefined, true]) {
    received.length = 0
    renderToStaticMarkup(React.createElement(module.Text, { allowFontScaling, style: { fontSize: 15, lineHeight: 23 } },
      "正文🙂", React.createElement(module.Text, { style: { fontSize: 12 } }, "引用")))
    assert.equal(received.length, 3)
    assert.ok(received.every(props => props.allowFontScaling === false))
    assert.equal(flatten(received[0].style).fontFamily, undefined)
    assert.equal(flatten(received[2].style).fontFamily, undefined)
    assert.equal(flatten(received[0].style).fontSize, 15)
    assert.equal(flatten(received[0].style).lineHeight, 23)
    assert.equal(flatten(received[1].style).fontFamily, "JiyingEmoji")
    assert.equal(flatten(received[2].style).fontSize, 12)
  }
})

test("共享输入框使用系统字体并保留字重、原生值、选区和输入回调", () => {
  const received: Record<string, unknown>[] = []
  const inputModule = loadComponent("components/mi-sans-text.tsx", {
    "react-native": {
      ...native,
      TextInput: (props: Record<string, unknown>) => {
        received.push(props)
        return React.createElement("input", { "data-font": flatten(props.style).fontFamily })
      },
    },
    "./emoji-text-runs": { splitEmojiText },
    "@/native/android-emoji-font-fallback": { getInputFontFamily: () => undefined, attachInputEmojiFallback: () => undefined },
  })
  for (const weight of ["400", "500", "600", "700"]) {
    const onChangeText = () => {}
    const onSelectionChange = () => {}
    const selection = { start: 2, end: 4 }
    renderToStaticMarkup(React.createElement(inputModule.TextInput, {
      value: "中文 abc 123🙂",
      selection,
      onChangeText,
      onSelectionChange,
      secureTextEntry: true,
      allowFontScaling: true,
      style: [{ color: "black", fontSize: 15 }, { fontWeight: weight }],
    }))
    const props = received.at(-1)!
    assert.equal(flatten(props.style).fontFamily, undefined)
    assert.equal(flatten(props.style).fontWeight, weight)
    assert.equal(flatten(props.style).color, "black")
    assert.equal(props.value, "中文 abc 123🙂")
    assert.equal(props.selection, selection)
    assert.equal(props.onChangeText, onChangeText)
    assert.equal(props.onSelectionChange, onSelectionChange)
    assert.equal(props.secureTextEntry, true)
    assert.equal(props.allowFontScaling, false)
    assert.equal(flatten(props.style).fontSize, 15)
    assert.equal(props.children, undefined)
  }
  renderToStaticMarkup(React.createElement(inputModule.TextInput, { style: { fontFamily: "CustomFont" } }))
  assert.equal(flatten(received.at(-1)!.style).fontFamily, "CustomFont")
})

test("普通文字保留系统字重和显式等宽样式，只为表情指定字体", () => {
  const html = renderToStaticMarkup(React.createElement(textModule.Text, { style: { fontWeight: "700" } },
    "加粗中文 123🙂", React.createElement(textModule.Text, { style: { fontFamily: "monospace" } }, "代码 abc")))
  assert.ok(html.startsWith('<span data-weight="700">'))
  assert.ok(html.includes('data-font="monospace"'))
  assert.ok(!html.includes("MiSans"))
  assertEmojiFonts(html, ["🙂"])
})

test("输入框保留系统字体级联和布局回调，仅替换原生实例时释放旧绑定", () => {
  let received: Record<string, unknown> = {}
  let attached: unknown, layouts = 0, detached = 0
  const module = loadComponent("components/mi-sans-text.tsx", {
    "react-native": { ...native, TextInput: (props: Record<string, unknown>) => { received = props; return null } },
    "./emoji-text-runs": { splitEmojiText },
    "@/native/android-emoji-font-fallback": {
      getInputFontFamily: (weight: string) => `SystemEmojiFallback-${weight}`,
      attachInputEmojiFallback: (input: unknown) => { attached = input; return () => { detached++ } },
    },
  })
  const event = { nativeEvent: { layout: { height: 40 } } }
  renderToStaticMarkup(React.createElement(module.TextInput, {
    style: { fontWeight: "700" },
    onLayout: (value: unknown) => { assert.equal(value, event); layouts++ },
  }))
  assert.equal(flatten(received.style).fontFamily, "SystemEmojiFallback-700")
  assert.equal(flatten(received.style).fontWeight, "700")
  const input = { focus() {} }
  const inputRef = received.ref as { current: unknown }
  inputRef.current = input
  const onLayout = received.onLayout as (value: unknown) => void
  onLayout(event)
  onLayout(event)
  assert.equal(attached, input)
  assert.equal(layouts, 2)
  assert.equal(detached, 0)
  const replacement = { focus() {} }
  inputRef.current = replacement
  onLayout(event)
  assert.equal(attached, replacement)
  assert.equal(layouts, 3)
  assert.equal(detached, 1)
})

test("普通消息的组件/Fragment纯文本路径使用同源emoji字体", () => {
  const html = renderToStaticMarkup(React.createElement(textModule.Text, null,
    React.createElement(mentions.MessageMentionText, { ...mentionProps, content: "消息😂与😵‍💫" })))
  assertEmojiFonts(html, ["😂", "😵‍💫"])
})

test("共享Text递归处理嵌套Fragment及数组而不改变文字", () => {
  const html = renderToStaticMarkup(React.createElement(textModule.Text, null,
    React.createElement(React.Fragment, null, "前", React.createElement(React.Fragment, null, ["😮‍💨", "后"]))))
  assertEmojiFonts(html, ["😮‍💨"])
  assert.equal(html.replace(/<[^>]+>/g, ""), "前😮‍💨后")
})

test("Markdown普通/加粗/斜体/代码文本全部使用同源emoji", () => {
  const html = renderToStaticMarkup(React.createElement(markdown.MarkdownFallback, {
    ...mentionProps, content: "普通🙂 **加粗😂** *斜体😮‍💨* `代码😵‍💫`", serverUrl: "",
  }))
  assertEmojiFonts(html, ["🙂", "😂", "😮‍💨", "😵‍💫"])
  assert.ok(html.includes('data-weight="600"'))
})

test("Markdown链接没有下划线，保留点击、Emoji字体与删除线", () => {
  const html = renderToStaticMarkup(React.createElement(markdown.MarkdownFallback, {
    ...mentionProps,
    content: "[说明🙂](https://example.invalid) ~~删除~~",
    serverUrl: "https://server.invalid",
  }))
  assert.ok(html.includes('data-clickable="true"'))
  assert.ok(!html.includes('data-decoration="underline"'))
  assert.ok(html.includes('data-decoration="line-through"'))
  assertEmojiFonts(html, ["🙂"])
})

test("链接与提及里的emoji字体正确且点击入口保留", () => {
  const content = "链接 https://example.invalid/🙂 提及 {(@user/12345678-1234-1234-1234-123456789abc)}"
  const html = renderToStaticMarkup(React.createElement(textModule.Text, null,
    React.createElement(mentions.MessageMentionText, { ...mentionProps, content })))
  assertEmojiFonts(html, ["🙂"])
  assert.ok(html.includes('data-clickable="true"'))
})
