import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { iconSizes, iconStroke } from "../src/components/icons/icon-metrics.ts"
import * as resources from "../src/features/conversation/stickers/sticker-resources.ts"
import * as textSession from "../src/features/conversation/composer/text-session.ts"
import { withDraftEditors } from "./draft-editor-fixture.ts"

const flush = () => new Promise((resolve) => setImmediate(resolve))
const sticker = { id: "builtin:0002", name: "庆祝", url: "/original.webp" }
const list = { initialized: true, builtinItems: [sticker], items: [sticker] }
const jsx = (type: any, props: any, key?: string) => ({ type, props, key })
function children(node: any): any[] {
  return node?.props ? [node, ...[node.props.children].flat(2).flatMap(children)] : []
}
function find(node: any, name: string) {
  return children(node).find((item) => item.type === name || item.type?.name === name)
}

// 只替换平台视图和挂载环境。每个组件单独保留钩子槽位，事件之间可选择是否提交一次渲染。
function harness() {
  const app = { currentState: "active", focused: true, addEventListener: () => ({ remove() {} }) }
  const notices: string[] = []
  let cursor = 0, slots: any[] = []
  const effects: (() => void)[] = []
  function effect(fn: () => unknown, deps: unknown[]) {
    const i = cursor++, state = slots, old = state[i]
    if (!old || deps.some((d, j) => !Object.is(d, old.deps[j]))) effects.push(() => {
      old?.cleanup?.()
      state[i] = { deps, cleanup: fn() }
    })
  }
  const modules: Record<string, any> = {
    react: {
      useRef(value: unknown) { return slots[cursor++] ??= { current: value } },
      useState(initial: any) {
        const i = cursor++, state = slots
        if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial
        return [state[i], (v: any) => { state[i] = typeof v === "function" ? v(state[i]) : v }]
      },
      useEffect: effect, useLayoutEffect: effect, useMemo: (fn: Function) => fn(),
      useSyncExternalStore: (_: unknown, current: Function) => current(),
      createContext: () => ({ Provider: "provider" }), useContext: () => modules.viewport,
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": {
      AppState: app, Pressable: "press", View: "view", ScrollView: "scroll", FlatList: "list",
      StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
    },
    "expo-image": { Image: "image" },
    "expo-router": { useIsFocused: () => app.focused },
    "@/components/icons/app-icon": { AppIcon: "icon" },
    "@/components/icons/icon-metrics": { iconSizes, iconStroke },
    "@/components/mi-sans-text": { Text: "text" },
    "@/xgui": {
      useXGUITheme: () => ({ colors: { brand: "brand", textSecondary: "secondary" } }), XGUIDialog: "dialog",
      useXGUIToast: () => ({ show: (v: any) => notices.push(v.message) }),
    },
    "@/xgui/components/xgui-overlay-host": { XGUIOverlay: "overlay" },
    "./sticker-resources": resources,
    "./text-session": textSession,
    "@/application/session/accounts": { needsVerification: (client: any) => !!client.verifying },
    "@/features/conversation/composer/message-composer": { MessageComposer: "composer" },
    "@/features/messages/delivery-notice": { ReviewSend: "review" },
  }
  function load(path: string) {
    const source = readFileSync(new URL("../src/features/conversation/" + path + ".tsx", import.meta.url), "utf8")
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const api: Record<string, any> = {}
    runInNewContext(js, { exports: api, require: (id: string) => modules[id] ?? {} })
    return api
  }
  function mount(component: Function) {
    const state: any[] = []
    return {
      render(props: any) {
        slots = state
        cursor = 0
        const tree = component(props)
        effects.splice(0).forEach((fn) => fn())
        return tree
      },
      close() { state.forEach((v) => v?.cleanup?.()) },
    }
  }
  modules["./sticker-image"] = load("stickers/sticker-image")
  return { mount, load, modules, app, notices }
}

test("每次打开面板即刷新，默认显示本地 Emoji，切分类不重复请求，换号不显示旧列表", async () => {
  const { mount, load, app } = harness()
  let reads = 0, closed = 0
  const api = {
    watch(fn: Function) { fn(list); return () => closed++ },
    async refresh() { reads++; return list },
  }
  const { StickerPanel } = load("stickers/sticker-panel")
  const panel = mount(StickerPanel)
  const render = (owner = api) => panel.render({ active: true, picker: { api: owner }, children: "本地 Emoji" })
  const select = (name: string) => children(render()).find((n) => n.props.accessibilityLabel === name).props.onPress()
  assert.equal(find(render(), "scroll").props.children, "本地 Emoji")
  assert.equal(reads, 1)
  select("动图表情")
  const tabs = children(render()).filter((node) => node.props.accessibilityRole === "tab")
  assert.equal(tabs.length, 3)
  for (const { props } of tabs) {
    const selected = props.accessibilityLabel === "动图表情"
    assert.equal(props.children.type, "icon")
    assert.equal(props.children.props.color, selected ? "brand" : "secondary")
    assert.equal(props.children.props.strokeWidth, selected ? iconStroke.activeTab : iconStroke.normal)
  }
  await flush()
  assert.equal(find(render(), "StickerGrid").props.items, list.builtinItems)
  function checkGrid() {
    const item = find(render(), "StickerGrid")
    const grid = mount(item.type)
    const flat = find(grid.render(item.props), "list").props
    assert.equal(flat.numColumns, 6)
    const cell = flat.renderItem({ item: sticker })
    assert.equal(cell.props.style.width, "" + 100 / 6 + "%")
    assert.equal(cell.props.style.aspectRatio, 1)
    grid.close()
  }
  checkGrid()
  select("我的收藏")
  assert.equal(find(render(), "StickerGrid").props.items, list.items)
  checkGrid()
  assert.equal(reads, 1)
  app.currentState = "background"
  assert.equal(find(render(), "StickerGrid"), undefined)
  assert.equal(closed, 1)
  app.currentState = "active"
  render()
  assert.equal(find(render(), "StickerGrid").props.items, list.items)
  const other = { ...api, watch: () => () => closed++ }
  assert.equal(find(render(other), "StickerGrid"), undefined)
  assert.equal(find(render(other), "StickerGrid"), undefined)
  panel.close()
  assert.equal(closed, 3)
  const before = reads
  const reopened = mount(StickerPanel)
  reopened.render({ active: true, picker: { api } })
  assert.equal(reads, before + 1)
  reopened.close()
})

test("没有缓存时在线分类只显示居中重试，点击恢复后两类共享新列表", async () => {
  const { mount, load } = harness()
  const panel = mount(load("stickers/sticker-panel").StickerPanel)
  let publish!: (value: typeof list) => void
  let reads = 0
  const api = {
    watch(fn: typeof publish) {
      publish = fn
      fn({ initialized: false, items: [], builtinItems: [] })
      return () => {}
    },
    async refresh() {
      if (++reads === 1) throw { code: "offline" }
      publish(list)
      return list
    },
  }
  const render = () => panel.render({ active: true, picker: { api }, children: "本地 Emoji" })
  const select = (name: string) => children(render()).find((n) => n.props.accessibilityLabel === name).props.onPress()
  render()
  await flush()
  assert.equal(find(render(), "scroll").props.children, "本地 Emoji")
  assert.equal(find(render(), "text"), undefined)
  for (const label of ["动图表情", "我的收藏"]) {
    select(label)
    const tree = render()
    const labels = children(tree).filter((n) => n.type === "text").map((n) => n.props.children)
    assert.deepEqual(labels, ["加载失败，点击重试"])
    assert.ok(children(tree).some((n) => n.props.style?.justifyContent === "center" &&
      n.props.style.alignItems === "center" && n.props.style.flex === 1 && find(n, "text")))
  }
  const retry = children(render()).find((n) => n.props.accessibilityRole === "button").props.onPress
  retry()
  retry()
  await flush()
  assert.equal(reads, 2)
  assert.equal(find(render(), "StickerGrid").props.items, list.items)
  select("动图表情")
  assert.equal(find(render(), "StickerGrid").props.items, list.builtinItems)
  panel.close()
})

test("刷新先于缓存读取失败时不闪报错，有缓存时展示列表或正常的空收藏提示", async () => {
  const { mount, load } = harness()
  const panel = mount(load("stickers/sticker-panel").StickerPanel)
  let publish!: (value: typeof list) => void
  const api = {
    watch(fn: typeof publish) { publish = fn; return () => {} },
    async refresh() { throw { code: "offline" } },
  }
  const render = () => panel.render({ active: true, picker: { api } })
  const select = (name: string) => children(render()).find((n) => n.props.accessibilityLabel === name).props.onPress()
  select("动图表情")
  render()
  await flush()
  assert.equal(find(render(), "text"), undefined)
  publish({ ...list, items: [] })
  assert.equal(find(render(), "StickerGrid").props.items, list.builtinItems)
  assert.equal(find(render(), "text"), undefined)
  select("我的收藏")
  assert.equal(find(render(), "text").props.children, "长按聊天中的表情，可添加到我的收藏")
  publish({ ...list, initialized: false })
  assert.equal(find(render(), "StickerGrid").props.items, list.items)
  assert.equal(find(render(), "text"), undefined)
  panel.close()
})

test("收藏网格只给可见项加载封面，短按发送，长按松开或滑动只结束预览", async () => {
  const { mount, load, notices } = harness()
  const calls: string[] = []
  const picker = {
    api: {
      watch(fn: Function) { fn(list); return () => {} },
      async refresh() { return list },
      async acquireImage(id: string, options: any) {
        calls.push(options.variant)
        return { id, originalFallback: true, localUri: "file:///one", async release() { calls.push("release") } }
      },
      remove: () => assert.fail("移动端不移除收藏"),
      upload: () => assert.fail("移动端不上传表情"),
    },
    async send(id: string) { calls.push("send:" + id); return true },
  }
  const panel = mount(load("stickers/sticker-panel").StickerPanel)
  const render = () => panel.render({ picker, active: true, disabled: false })
  children(render()).find((n) => n.props.accessibilityLabel === "我的收藏").props.onPress()
  render()
  const selected = () => find(render(), "StickerGrid")
  const grid = mount(selected().type)
  const draw = () => grid.render(selected().props)
  const flat = () => find(draw(), "list").props
  const cell = () => find(flat().renderItem({ item: sticker }), "StickerImage")
  assert.equal(flat().numColumns, 6)
  assert.equal(cell(), undefined)
  flat().onViewableItemsChanged({ viewableItems: [{ item: sticker }] })
  const image = mount(cell().type)
  const display = () => image.render(cell().props)
  display()
  await flush()
  assert.equal(find(display(), "image").props.autoplay, false)
  const press = display().props
  press.onPressIn()
  press.onPressOut?.()
  press.onPress()
  assert.deepEqual(calls, ["thumbnail", "send:" + sticker.id])
  assert.ok(selected())
  assert.equal(find(draw(), "dialog"), undefined)
  press.onPressIn()
  press.onLongPress()
  const preview = find(draw(), "overlay")
  assert.equal(find(preview, "view").props.pointerEvents, "none")
  assert.equal(find(preview, "StickerImage").props.variant, "original")
  flat().onScrollBeginDrag()
  press.onPressOut()
  assert.equal(find(draw(), "dialog"), undefined)
  for (const immediate of [true, false]) {
    press.onPressIn()
    press.onLongPress()
    if (!immediate) assert.ok(find(draw(), "overlay"))
    press.onPressOut()
    press.onPress()
    const tree = draw()
    assert.equal(find(tree, "overlay"), undefined)
    assert.equal(find(tree, "dialog"), undefined)
    assert.equal(cell().props.disabled, false)
  }
  assert.deepEqual(calls, ["thumbnail", "send:" + sticker.id])
  assert.deepEqual(notices, [])
  press.onPressIn()
  press.onPressOut()
  press.onPress()
  flat().onViewableItemsChanged({ viewableItems: [] })
  assert.equal(cell(), undefined)
  image.close()
  grid.close()
  panel.close()
  assert.deepEqual(calls, ["thumbnail", "send:" + sticker.id, "send:" + sticker.id, "release"])
})

test("同一位置切换实例不显示旧图，旧错误不伤新图，重试重新取得本地句柄", async () => {
  const { mount, modules } = harness()
  const released: string[] = []
  function props(name: string) {
    return {
      id: sticker.id, variant: "original", label: sticker.name,
      api: { async acquireImage(id: string) {
        return { id, localUri: "file:///" + name, async release(o: any) { released.push(name + (o?.invalid ? ":invalid" : "")) } }
      } },
    }
  }
  const a = props("one"), b = props("two")
  const component = mount(modules["./sticker-image"].StickerImage)
  const image = (props: object) => find(component.render(props), "image")?.props
  assert.equal(image(a), undefined)
  await flush()
  const old = image(a)
  assert.equal(old.autoplay, true)
  assert.equal(old.cachePolicy, "none")
  assert.equal(image(b), undefined)
  await flush()
  old.onError()
  assert.equal(image(b).source.uri, "file:///two")
  image(b).onError()
  const retry = component.render(b).props
  assert.match(retry.accessibilityLabel, /重新加载/)
  retry.onPress()
  assert.equal(image(b), undefined)
  await flush()
  assert.equal(image(b).source.uri, "file:///two")
  component.close()
  assert.deepEqual(released, ["one", "two:invalid", "two"])
})

test("表情原图只交给前台、焦点路由内该列表的可见行，离屏时保留消息尺寸", () => {
  const { app, load, mount, modules } = harness()
  const { StickerViewport, StickerMessage } = load("stickers/sticker-message")
  const viewport = mount(StickerViewport), bubble = mount(StickerMessage)
  const api = {}, body = { type: "sticker", stickerId: sticker.id }
  const client = { stickers: api, verifying: false }
  const render = (active: boolean, messageId: string) => {
    modules.viewport = viewport.render({ client, active, visible: new Set(["msg"]) }).props.value
    const tree = bubble.render({ messageId, body })
    assert.equal(tree.props.style.width, 120)
    return find(tree, "StickerImage")?.props
  }
  assert.equal(render(true, "msg").api, api)
  assert.equal(render(true, "msg").variant, "original")
  assert.equal(render(true, "other"), undefined)
  assert.equal(render(false, "msg"), undefined)
  app.focused = false
  assert.equal(render(true, "msg"), undefined)
  app.focused = true
  app.currentState = "inactive"
  assert.equal(render(true, "msg"), undefined)
  app.currentState = "active"
  assert.equal(render(true, "msg").id, sticker.id)
  client.verifying = true
  assert.equal(render(true, "msg"), undefined)
  assert.equal(find(bubble.render({ messageId: "msg", body }), "text").props.children, "[表情]")
})

function editorClient() {
  let saved: Record<string, unknown> | null = null, revision = 0
  const requests: any[] = []
  const client = {
    verifying: false,
    stickers: {},
    drafts: {
      async get() { return saved },
      async saveVersion(_id: string, value: Record<string, unknown>) { saved = value; return { revision: ++revision } },
      async clear() { saved = null },
      async save(_id: string, value: Record<string, unknown>) { saved = value },
    },
    messages: {
      async send() { return assert.fail("不能改为发送文字") },
      async sendSticker(input: any) { requests.push({ ...input }); return { localId: requests.length } },
    },
  }
  withDraftEditors(client)
  return { client, requests }
}

test("使用真实草稿会话：表情只发 ID，受理后才清对应引用，保留草稿和提及；结果不明停止重发", async () => {
  const { app, load, mount, notices } = harness()
  const { client, requests } = editorClient()
  const editor = mount(load("composer/sdk-composer").SDKComposer)
  let reply = "original", accepted = 0
  const render = (active = true, owner = client) => editor.render({
    client: owner, conversationId: "topic", active, onAccepted: () => accepted++,
    actions: { replyTarget: reply ? { id: reply } : null, clearReply(id: string) { if (reply === id) reply = "" } },
  })
  const composer = () => find(render(), "composer").props
  render()
  await flush()
  const mentions = [{ targetType: "all", id: "all", label: "所有人", start: 0, end: 4 }]
  composer().onDraftChange("@所有人 进度", mentions)
  const old = composer().stickerPicker.send
  const enqueue = client.messages.sendSticker
  client.messages.sendSticker = async () => { throw { outcome: "not_started" } }
  assert.equal(await old(sticker.id), false)
  assert.equal(reply, "original")
  assert.equal(accepted, 0)
  client.messages.sendSticker = enqueue
  const first = old(sticker.id)
  assert.equal(composer().disabled, true)
  assert.equal(await old(sticker.id), false)
  assert.match(notices[0], /正在发送/)
  assert.equal(await first, true)
  assert.equal(reply, "")
  assert.equal(accepted, 1)
  assert.deepEqual(requests, [{ conversationId: "topic", stickerId: sticker.id, replyToMessageId: "original" }])
  assert.equal(composer().currentDraft().value, "@所有人 进度")
  assert.deepEqual(composer().currentDraft().mentions, mentions)
  reply = "next"
  const second = composer().stickerPicker.send(sticker.id)
  reply = "newer"
  assert.equal(await second, true)
  assert.equal(reply, "newer")
  const send = composer().stickerPicker.send
  render(false)
  assert.equal(await send(sticker.id), false)
  render()
  client.verifying = true
  assert.equal(await send(sticker.id), false)
  client.verifying = false
  const paused = send(sticker.id)
  app.currentState = "background"
  assert.equal(await paused, false)
  app.currentState = "active"
  assert.equal(requests.length, 2)
  client.messages.sendSticker = async () => { throw { outcome: "unknown" } }
  assert.equal(await send(sticker.id), false)
  assert.equal(find(render(), "composer"), undefined)
  assert.equal(find(render(), "review").props.state.value, "@所有人 进度")
  client.messages.sendSticker = enqueue
  assert.equal(await send(sticker.id), false)
  assert.equal(requests.length, 2)
  assert.equal(reply, "newer")
  const other = editorClient()
  render(true, other.client)
  await flush()
  assert.equal(await send(sticker.id), false, "旧账号回调不能借用新编辑器发送")
  assert.equal(requests.length, 2)
  assert.deepEqual(other.requests, [])
  editor.close()
})
