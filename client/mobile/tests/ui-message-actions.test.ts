import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"
import vm from "node:vm"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"
import * as uiMessages from "../src/adapters/sdk/ui-message.ts"

const require = createRequire(import.meta.url)
function load(name: string, overrides: Record<string, unknown>, extension = "tsx") {
  const source = readFileSync(new URL(`../src/features/conversation/messages/${name}.${extension}`, import.meta.url), "utf8")
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} as Record<string, React.ElementType> }
  new vm.Script(`(function(require, exports, module) {${output}\n})`).runInThisContext()(
    (id: string) => id in overrides ? overrides[id] : require(id), module.exports, module,
  )
  return module.exports
}

type NodeProps = {
  accessibilityLabel?: string
  accessibilityState?: { disabled?: boolean }
  children?: React.ReactNode
  disabled?: boolean
  onPress?: (event: unknown) => void
  onPressIn?: (event: unknown) => void
  onLongPress?: (event: unknown) => void
  selectable?: boolean
}

function fixture(platform: string, answered = false, actions = true) {
  const nodes: { kind: string; props: NodeProps }[] = []
  let menus = 0, images = 0, links = 0, submissions = 0
  const host = (kind: string) => (props: NodeProps) => {
    nodes.push({ kind, props })
    return React.createElement("span", null, props.children)
  }
  const Text = host("Text")
  const View = host("View")
  const overrides = {
    react: { ...React, useState: (initial: unknown) => React.useState(
      initial && typeof initial === "object" && "status" in initial
        ? { answer: answered ? ["a"] : [], status: "ready" }
        : initial,
    ) },
    "react-native": {
      Text, View, Pressable: host("Pressable"), Image: host("Image"), ScrollView: View,
      StyleSheet: { create: (s: unknown) => s },
      useWindowDimensions: () => ({ width: 390 }),
      Platform: { OS: platform }, AppState: { currentState: "active" },
      Alert: { alert: () => { links++ } }, Linking: { openURL: () => Promise.resolve() },
    },
    "@/components/mi-sans-text": { Text, ScalableText: Text },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }) },
    "@/core/ui-message": uiMessages,
    "lucide-react-native": { Check: View },
    "expo-router": { useIsFocused: () => true, useRouter: () => ({ push() {} }) },
    "@/features/conversation/messages/message-mention-text": {},
    "@/navigation/image-preview": {},
  }
  const markdown = { MarkdownMessage: (props: any) => React.createElement(Text, { onLongPress: props.ui?.onLongPress }, props.content) }
  const card = load("ui-message", { ...overrides, "./markdown-message": markdown })
  const body = {
    type: "ui", version: 1,
    blocks: [
      { type: "text", text: "正文" },
      { type: "markdown", text: "[Markdown 链接](https://example.com/markdown)" },
      { type: "row", items: [{ type: "link", title: "链接", url: "https://example.com/link" }, { type: "button", title: "按钮", url: "https://example.com/button" }] },
      { type: "image", file_id: "11111111-1111-4111-8111-111111111111", width: 320, height: 160, alt: "图片" },
      { type: "choice", title: "何时？", selection: "single", options: [{ id: "a", label: "今天" }, { id: "b", label: "明天" }] },
    ],
  }
  assert.ok(uiMessages.readUIMessage(body))
  renderToStaticMarkup(React.createElement(card.UIMessageCard, {
    choice: { answer: answered ? ["a"] : [], status: "ready" }, onSubmitChoice: async () => { submissions++ }, body, conversationId: "conversation", messageId: "message", currentUserId: "me",
    server: { id: "server", url: "https://server.invalid" },
    resourceStates: new Map([["11111111-1111-4111-8111-111111111111", { resource: { uri: "file:///image" } }]]),
    onImagePress() { images++ }, onLongPress: actions ? () => { menus++ } : undefined,
  }))
  const event = { stopPropagation() {} }
  return { nodes, event, counts: () => ({ menus, images, links, submissions }) }
}

for (const platform of ["android", "ios"]) {
  test(`${platform}: UI card, text, Markdown links and controls open the message menu`, () => {
    const f = fixture(platform)
    const press = (label: string) => {
      const node = f.nodes.find(n => n.kind === "Pressable" && n.props.accessibilityLabel === label)!
      assert.ok(node, label)
      assert.equal(node.props.disabled, undefined)
      node.props.onPressIn?.(f.event)
      assert.equal(typeof node.props.onLongPress, "function", label)
      node.props.onLongPress!(f.event)
      node.props.onPress?.(f.event)
    }
    for (const label of ["应用消息", "链接", "按钮", "查看完整图片：图片", "今天", "明天", "提交选择"]) press(label)
    const text = f.nodes.find(n => n.kind === "Text" && n.props.children === "正文")!
    assert.equal(text.props.selectable, false)
    text.props.onLongPress!(f.event)
    const markdownLink = f.nodes.find(n => n.kind === "Text" && typeof n.props.children === "string" && n.props.children.startsWith("[Markdown"))!
    markdownLink.props.onLongPress!(f.event)
    assert.deepEqual(f.counts(), { menus: 9, images: 0, links: 0, submissions: 0 })

    // A subsequent ordinary tap still performs the original action.
    const image = f.nodes.find(n => n.props.accessibilityLabel === "查看完整图片：图片")!
    image.props.onPressIn!(f.event)
    image.props.onPress!(f.event)
    assert.equal(f.counts().images, 1)
  })

  test(`${platform}: answered choices allow the message menu while remaining locked`, () => {
    const f = fixture(platform, true)
    const option = f.nodes.find(n => n.props.accessibilityLabel === "今天")!
    assert.equal(option.props.accessibilityState?.disabled, true)
    option.props.onPressIn!(f.event)
    option.props.onLongPress!(f.event)
    option.props.onPress!(f.event)
    assert.deepEqual(f.counts(), { menus: 1, images: 0, links: 0, submissions: 0 })
  })

  test(`${platform}: disabling message actions removes long-press handlers`, () => {
    const f = fixture(platform, false, false)
    assert.ok(f.nodes.every(n => n.props.onLongPress === undefined))
  })

  test(platform+": SDK message copy projection includes all public UI text",()=>{
    const text="正文".repeat(500)+"末尾仍可复制"
    assert.equal(uiMessages.uiPublicText({type:"ui",version:1,blocks:[{type:"text",text}]}),text)
  })
}
