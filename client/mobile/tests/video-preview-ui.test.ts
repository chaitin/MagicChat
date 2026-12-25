import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import { createAttachmentScope } from "../src/features/conversation/attachments/attachment-scope.ts"
import { buildImagePreviewGallery } from "../src/features/image-preview/image-preview-gallery.ts"
import { formatFileSize } from "@/domain/messages/message-presenter"
import * as iconMetrics from "../src/components/icons/icon-metrics.ts"

function harness(file = "../src/features/video-preview/video-preview-view.tsx", saveSDKImage = async () => {}) {
  let cursor = 0
  let pending: (() => void)[] = []
  const slots: any[] = []
  const requests: any[] = []
  const diagnostics: unknown[][] = []
  const environment = { focused: true, appState: "active", status: "readyToPlay", backs: 0, plays: 0, pauses: 0 }
  let appStateListener = (_value: string) => {}
  const player = {
    get status() { return environment.status },
    play: () => environment.plays++,
    pause: () => environment.pauses++,
  }
  const react = {
    useCallback: (fn: Function) => fn,
    useMemo: (fn: Function) => fn(),
    useRef(value: unknown) {
      const index = cursor++
      slots[index] ??= { current: value }
      return slots[index]
    },
    useState(initial: unknown) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial
      return [slots[index], (value: any) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value
      }]
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const index = cursor++
      const previous = slots[index]
      if (!previous || deps.some((dep, position) => !Object.is(dep, previous.deps[position]))) {
        pending.push(() => {
          previous?.cleanup?.()
          slots[index] = { deps, cleanup: effect() }
        })
      }
    },
  }
  const exports: Record<string, any> = {}
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const context = {
    exports, AbortController, Error,
    console: {
      warn: (...args: unknown[]) => diagnostics.push(args),
      error: (...args: unknown[]) => diagnostics.push(args),
    },
    require(name: string) {
      if (name === "react") return { ...react, useLayoutEffect: react.useEffect }
      if (name === "react/jsx-runtime") return {
        jsx: (type: unknown, props: unknown) => ({ type, props }),
        jsxs: (type: unknown, props: unknown) => ({ type, props }),
      }
      if (name === "expo") return { useEvent: () => ({ status: environment.status }) }
      if (name === "expo-router") return { useIsFocused: () => environment.focused }
      if (name === "expo-navigation-bar") return { NavigationBar: "NavigationBar" }
      if (name === "expo-status-bar") return { StatusBar: "StatusBar" }
      if (name === "expo-video") {
        if (!file.endsWith("video-preview-view.tsx")) throw new Error("聊天卡片不能加载播放器")
        return { VideoView: "VideoView", useVideoPlayer: (_uri: string, setup: Function) => { setup(player); return player } }
      }
      if (name === "@hugeicons/core-free-icons/dist/esm/PlayIcon") return { __esModule: true, default: "Play" }
      if (name === "@hugeicons/core-free-icons/dist/esm/Cancel01Icon") return { __esModule: true, default: "Close" }
      if (name === "@/components/icons/app-icon") return { AppIcon: "AppIcon" }
      if (name === "@/components/icons/icon-metrics") return iconMetrics
      if (name === "react-native") return {
        AppState: { get currentState() { return environment.appState }, addEventListener: (_name: string, listener: typeof appStateListener) => { appStateListener = listener; return { remove() {} } } },
        Pressable: "Pressable", View: "View",
        StyleSheet: { create: (styles: unknown) => styles, absoluteFill: { position: "absolute" } },
      }
      if (name === "react-native-safe-area-context") return { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }
      if (name === "@/components/mi-sans-text") return { Text: "Text" }
      if (name === "@/core/resource-models") return {}
      if (name === "@/data/resources/resource-media-library") return { MediaLibraryPermissionError: Error }
      if (name === "@/features/image-preview/image-preview-gallery") return { buildImagePreviewGallery }
      if (name === "@/features/image-preview/image-preview-view") return { ImagePreviewView: "ImagePreview" }
      if (name === "@/features/video-preview/video-preview-view") return { VideoPreviewView: "VideoPreview" }
      if (name === "./attachment-scope") return { createAttachmentScope }
      if (name === "./use-attachments") return { prepare: undefined }
      if (name === "@/features/me/use-avatar-preview") return { saveSDKImage }
      if (name === "@/navigation/session-page") return { LivePage: "LivePage" }
      if (name === "@/domain/messages/message-presenter") return { formatFileSize }
      if (name === "@/xgui") return {
        useXGUIToast: () => ({ show() {} }),
        XGUIButton: "XGUIButton", XGUILoadingIcon: "XGUILoadingIcon", XGUIProgress: "XGUIProgress",
        useXGUITheme: () => ({ colors: { background4: "bg-4", background2: "bg-2" } }),
      }
      throw new Error(`unexpected import ${name}`)
    },
  }
  runInNewContext(code, context)
  return {
    api: exports, components: exports, requests, environment, diagnostics,
    background(value: string) { environment.appState = value; appStateListener(value) },
    render(component: Function, props?: unknown) {
      cursor = 0
      pending = []
      return component(props)
    },
    commit() { pending.forEach((effect) => effect()); pending = [] },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()) },
    strictReplay() {
      slots.forEach((slot, index) => {
        if (slot?.deps) { slot.cleanup?.(); slots[index] = undefined }
      })
    },
  }
}

function nodes(node: any): any[] {
  if (!node || typeof node !== "object") return []
  if (Array.isArray(node)) return node.flatMap(nodes)
  return [node, ...nodes(node.props?.children)]
}
function text(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (!node || typeof node !== "object") return ""
  return Array.isArray(node) ? node.map(text).join("") : text(node.props?.children)
}
const resource = { uri: "file:///cache/video.mp4", sizeBytes: 1024, identity: "video", source: "cache" }

test("SDK 图库失焦和退后台释放预读，保存只保留当前原图，恢复时重新获取", async () => {
  const gate = Promise.withResolvers<void>()
  const h = harness("../src/features/conversation/attachments/attachment-preview.tsx", () => gate.promise)
  const held = new Set<string>()
  const ids = ["a", "b", "c"]
  const media = {
    client: { attachments: { async acquire(fileId: string) {
      assert.ok(!held.has(fileId))
      held.add(fileId)
      return {fileId, sizeBytes: 1, localUri: "file:///test/" + fileId, async release() { held.delete(fileId) }}
    } } },
    preview: {kind:"image", fileId:"b"}, messageId:"b",
    messages: ids.map((id,seq) => ({id,seq,body:{type:"image", fileId:id}})),
    refs: new Map(ids.map(fileId => [fileId,{fileId,kind:"image", type:"attachment"}])),
    closePreview: () => assert.fail("失焦不能关闭路由"),
  }
  const page = h.api.AttachmentPreview({media, routed:true}).props.children
  async function draw() {
    const result = h.render(page.type, page.props)
    h.commit()
    await new Promise(resolve => setImmediate(resolve))
    return result
  }
  await draw()
  assert.deepEqual([...held].sort(), ids)
  h.environment.focused = false
  assert.equal(await draw(), null)
  assert.equal(held.size, 0)
  h.environment.focused = true
  await draw()
  const saving = (await draw()).props.onSave()
  h.background("background")
  assert.equal(await draw(), null)
  assert.deepEqual([...held], ["b"])
  gate.resolve()
  await saving
  await draw()
  assert.equal(held.size, 0)
  h.background("active")
  await draw()
  assert.deepEqual([...held].sort(), ids)
  h.unmount()
  assert.equal(held.size, 0)
})

test("聊天视频卡片仅显示bg-4和bg-2播放按钮，长按不会误打开预览", () => {
  const h = harness("../src/features/conversation/messages/message-video.tsx")
  let presses = 0, longPresses = 0
  const node = h.render(h.api.MessageVideo, { roundedBottom: true, onPress: () => presses++, onLongPress: () => longPresses++ })
  h.commit()
  assert.equal(h.requests.length, 0)
  assert.equal(node.props.style.at(-1).backgroundColor, "bg-4")
  const icon = nodes(node).find((item) => item.type === "AppIcon" && item.props.icon === "Play")
  assert.equal(icon.props.fill, "bg-2")
  assert.equal(icon.props.size, 28)
  node.props.onPressIn()
  node.props.onLongPress()
  node.props.onPress()
  assert.equal(longPresses, 1)
  assert.equal(presses, 0)
  node.props.onPressIn()
  node.props.onPress()
  assert.equal(presses, 1)
})

test("视频在播放与退出时固定使用textureView，避免切换原生渲染层", () => {
  const h = harness()
  for (const active of [true, false]) {
    const tree = h.render(h.components.DownloadedVideo, { active, resource, onRetry() {} }); h.commit()
    const video = nodes(tree).find((node) => node.type === "VideoView")
    assert.equal(video.props.surfaceType, "textureView")
  }
  assert.equal(h.environment.plays, 1)
  assert.ok(h.environment.pauses > 0)
  assert.equal(h.requests.length, 0)
  h.unmount()
})

test("播放页隐藏全屏和设置按钮但保留原生播放控制", () => {
  const h = harness()
  const tree = h.render(h.components.DownloadedVideo, { active: true, resource, onRetry() {} }); h.commit()
  const video = nodes(tree).find((node) => node.type === "VideoView")
  assert.equal(video.props.fullscreenOptions.enable, false)
  assert.equal(video.props.buttonOptions.showSettings, false)
  assert.equal(video.props.nativeControls, true)
  h.unmount()
})

test("播放器只在就绪且前台时自动播放一次，缓冲变化不强制暂停，后台返回不自动出声", () => {
  const h = harness()
  const playingProps = { active: true, resource, onRetry() {} }
  h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(h.environment.plays, 1)
  h.environment.status = "loading"
  h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(h.environment.pauses, 0)
  h.environment.status = "readyToPlay"
  h.render(h.components.DownloadedVideo, { ...playingProps, active: false }); h.commit()
  assert.ok(h.environment.pauses > 0)
  h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(h.environment.plays, 1)
  h.unmount()
  assert.equal(h.requests.length, 0)
})

test("播放结束进入idle后不显示准备播放，也不自动重播", () => {
  const h = harness()
  const playingProps = { active: true, resource, onRetry() {} }
  h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(h.environment.plays, 1)

  h.environment.status = "idle"
  let tree = h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(nodes(tree).some((node) => node.type === "XGUILoadingIcon"), false)
  assert.doesNotMatch(text(tree), /正在准备播放/)
  assert.equal(h.environment.plays, 1)

  const video = nodes(tree).find((node) => node.type === "VideoView")
  assert.equal(video.props.nativeControls, true)
  video.props.player.play()
  h.environment.status = "loading"
  tree = h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(nodes(tree).some((node) => node.type === "XGUILoadingIcon"), true)
  h.environment.status = "readyToPlay"
  tree = h.render(h.components.DownloadedVideo, playingProps); h.commit()
  assert.equal(nodes(tree).some((node) => node.type === "XGUILoadingIcon"), false)
  assert.equal(h.environment.plays, 2)
  assert.equal(h.requests.length, 0)
  h.unmount()
})

test("准备播放提示只在loading时出现，初始idle和暂停不误显示", () => {
  for (const status of ["idle", "loading", "readyToPlay"]) {
    const h = harness()
    h.environment.status = status
    const tree = h.render(h.components.DownloadedVideo, { active: false, resource, onRetry() {} }); h.commit()
    assert.equal(nodes(tree).some((node) => node.type === "XGUILoadingIcon"), status === "loading")
    assert.equal(text(tree).includes("正在准备播放"), status === "loading")
    h.unmount()
  }
})

test("解码失败只提供重试播放，不重新下载文件", () => {
  const h = harness()
  h.environment.status = "error"
  let retries = 0
  const tree = h.render(h.components.DownloadedVideo, { active: true, resource, onRetry: () => retries++ }); h.commit()
  assert.match(text(tree), /视频已下载，但无法播放/)
  nodes(tree).find((node) => node.type === "XGUIButton").props.onPress()
  assert.equal(retries, 1)
  assert.equal(h.requests.length, 0)
  assert.equal(h.environment.plays, 0)
})
