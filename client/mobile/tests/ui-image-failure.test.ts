import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as messages from "../src/adapters/sdk/ui-message.ts"

const source = readFileSync(new URL("../src/features/conversation/messages/ui-message.tsx", import.meta.url), "utf8")
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText

type Element = { type: string | ((props: any) => Element); props: any; key?: string }
function fixture(platform: string) {
  const fileId = "11111111-1111-4111-8111-111111111111"
  const slots = new Map<string, unknown[]>()
  let path = "", cursor = 0, reloads = 0, previews = 0, menus = 0
  let resource: unknown = { uri: "file:///cached.png", identity: "attachment", source: "cache", sizeBytes: 12 }
  let status = "ready"
  const hook = (initial: unknown) => {
    const state = slots.get(path) ?? []
    slots.set(path, state)
    const index = cursor++
    if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial
    return [state[index], (value: unknown) => { state[index] = typeof value === "function" ? value(state[index]) : value }]
  }
  const jsx = (type: Element["type"], props: any, key?: string) => ({ type, props, key })
  const dependencies: Record<string, unknown> = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: { useState: hook, useRef: (initial: unknown) => hook({ current: initial })[0], useMemo: (fn: () => unknown) => fn(), useEffect() {} },
    "react-native": { Image: "Image", Pressable: "Pressable", View: "View", Platform: { OS: platform }, useWindowDimensions: () => ({ width: 390 }) },
    "expo-router": { useIsFocused: () => false },
    "@/components/mi-sans-text": { Text: "Text", ScalableText: "Text" },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }) },
    "@react-native-async-storage/async-storage": {},
    "@/data/protected-api-client": {},
    "@/core/ui-message": messages,
    "../../../../../shared/ui-choice-session": {},
    "./markdown-message": {},
  }
  const exports: { UIMessageCard?: Element["type"] } = {}
  runInNewContext(code, { exports, require: (id: string) => {
    assert.ok(id in dependencies, id)
    return dependencies[id]
  } })
  const render = () => {
    const nodes: Element[] = []
    function walk(node: any, current: string) {
      if (!node || typeof node !== "object") return
      if (Array.isArray(node)) { node.forEach((value, i) => walk(value, `${current}/${value?.key ?? i}`)); return }
      if (typeof node.type === "function") {
        path = `${current}/${node.type.name}`; cursor = 0
        walk(node.type(node.props), path)
      } else {
        nodes.push(node)
        walk(node.props.children, `${current}/children`)
      }
    }
    walk(jsx(exports.UIMessageCard!, {
      body: { type: "ui", version: 1, blocks: [{ type: "image", file_id: fileId, width: 200, height: 100, alt: "流程图替代文字" }] },
      currentUserId: "user", server: { id: "server", url: "https://example.com" },
      resourceStates: new Map([[fileId, { resource, status, error: null }]]),
      onImagePress() { previews++ }, onLongPress() { menus++ },
      onResourceError(id: string) { assert.equal(id, fileId); reloads++ },
    }), "root")
    return nodes
  }
  return { render, counts: () => ({ reloads, previews, menus }), loading() { resource = null; status = "loading" },
    resolved() { resource = { uri: "file:///cached.png", identity: "attachment", source: "network", sizeBytes: 12 }; status = "ready" } }
}

for (const platform of ["android", "ios"]) {
  test(`${platform}: native decode failure displays alt, reloads once, and recovers even with the same URI`, () => {
    const f = fixture(platform)
    const image = f.render().find(node => node.type === "Image")!
    assert.ok(image)
    image.props.onError()
    const failed = f.render()
    assert.equal(failed.some(node => node.type === "Image"), false)
    assert.ok(failed.some(node => node.type === "Text" && node.props.children === "流程图替代文字"))
    const action = failed.find(node => node.props.accessibilityLabel === "查看完整图片：流程图替代文字")!
    action.props.onPress?.({})
    action.props.onLongPress({ stopPropagation() {} })
    assert.deepEqual(f.counts(), { reloads: 1, previews: 0, menus: 1 })
    f.loading()
    assert.equal(f.render().some(node => node.type === "Image"), false)
    f.resolved()
    const recovered = f.render().find(node => node.type === "Image")!
    assert.equal(recovered.props.source.uri, "file:///cached.png")
    const preview = f.render().find(node => node.props.accessibilityLabel === "查看完整图片：流程图替代文字")!
    preview.props.onPressIn({}); preview.props.onPress({})
    assert.equal(f.counts().previews, 1)
    recovered.props.onError()
    assert.equal(f.counts().reloads, 1, "persistent corruption must not cause an endless download loop")
    assert.ok(f.render().some(node => node.type === "Text" && node.props.children === "流程图替代文字"))
  })
  test(`${platform}: missing resources show visible alt text`, () => {
    const f = fixture(platform)
    f.loading()
    const nodes = f.render()
    assert.equal(nodes.some(node => node.type === "Image"), false)
    assert.ok(nodes.some(node => node.type === "Text" && node.props.children === "流程图替代文字"))
  })
}
