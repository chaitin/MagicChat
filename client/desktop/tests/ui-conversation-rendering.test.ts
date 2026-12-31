import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { runInNewContext } from "node:vm"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import * as ui from "../../sdk/typescript/ui-message.ts"
import { uiLayout, uiChoiceWebColors } from "../../shared/ui-message.ts"
import { participantKey, participantName } from "../src/shared/participant-name.ts"
import {
  displayMessage,
  displayPending,
  mergeOutgoing,
  conversationRow,
} from "../src/renderer/features/chat/sdk-display-model.ts"
import type { ReadMessage, ReadRoom } from "../src/shared/sdk-chat.ts"

type Element = { type: any; props: any; key?: string }
type Cell = { value?: any; deps?: unknown[]; cleanup?: () => void }

// Execute the production conversation, list, body, card and media hook. Only
// unrelated chrome and the platform bridge are replaced by this hook host.
function fixture() {
  const root = fileURLToPath(new URL("../src/renderer/features/chat/", import.meta.url))
  const cells = new Map<string, Cell[]>()
  let path = "",
    cursor = 0
  let effects: (() => void)[] = []
  const seen = new Set<string>()
  const jsx = (type: any, props: any, key?: string): Element => ({ type, props, key })
  function cell() {
    const slots = cells.get(path) ?? []
    cells.set(path, slots)
    return (slots[cursor++] ??= {})
  }
  const react = {
    Fragment: Symbol("fragment"),
    memo: (fn: any) => fn,
    forwardRef: (fn: any) => (props: any) => fn(props, props.ref),
    useContext: (context: any) => context.value,
    createContext: (value: any) => {
      const context = { value, Provider: {} as any }
      context.Provider = { context }
      return context
    },
    useMemo: (fn: () => any) => fn(),
    useCallback: (fn: any) => fn,
    useState(initial: any) {
      const slot = cell()
      if (!("value" in slot)) slot.value = typeof initial === "function" ? initial() : initial
      return [
        slot.value,
        (value: any) => {
          slot.value = typeof value === "function" ? value(slot.value) : value
        },
      ]
    },
    useRef(initial: any) {
      const slot = cell()
      return (slot.value ??= { current: initial })
    },
    useEffect(effect: () => any, deps?: unknown[]) {
      const slot = cell()
      if (
        deps &&
        slot.deps &&
        deps.length === slot.deps.length &&
        deps.every((v, i) => Object.is(v, slot.deps![i]))
      )
        return
      effects.push(() => {
        slot.cleanup?.()
        slot.deps = deps
        slot.cleanup = effect()
      })
    },
    useLayoutEffect(effect: () => any, deps?: unknown[]) {
      react.useEffect(effect, deps)
    },
  }
  const chrome = (props: any) => props.children
  const blank = () => null
  const uiChrome = new Proxy({}, { get: () => chrome })
  const dialogContext = react.createContext({ open: false, setOpen: (_open: boolean) => {} })
  const dialogs = {
    Dialog(props: any) {
      const [shown, setOpen] = react.useState(false)
      return jsx(dialogContext.Provider, {
        value: { open: props.open ?? shown, setOpen: props.onOpenChange ?? setOpen },
        children: props.children,
      })
    },
    DialogTrigger({ children }: any) {
      const state = react.useContext(dialogContext)
      return { ...children, props: { ...children.props, onClick: () => state.setOpen(true) } }
    },
    DialogContent({ children }: any) {
      return react.useContext(dialogContext).open ? children : null
    },
    DialogHeader: chrome,
    DialogTitle: chrome,
    DialogDescription: chrome,
    DialogFooter: chrome,
  }
  const votes: any[] = [],
    acquisitions: any[] = [],
    releases: any[] = []
  const target = {
    targetId: "account",
    viewId: "view",
    conversationId: "room",
    requestId: "request",
  }
  const writer = {
    vote: async (input: any) => {
      votes.push(input)
      return { ok: true, data: null }
    },
    read: async () => ({ ok: true, data: null }),
  }
  const window = {
    desktop: {
      writer,
      chatTools: {},
      sdkOffice: {},
      sdkMedia: {
        acquire: async (input: any) => {
          acquisitions.push(input)
          return { ok: true, data: { url: "asset:" + input.key } }
        },
        release: async (input: any) => {
          releases.push(input)
          return { ok: true, data: null }
        },
      },
    },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  }
  const production = new Set(
    [
      "sdk-conversation.tsx",
      "sdk-display-model.ts",
      "components/message-list.tsx",
      "message-body-renderer.tsx",
      "message-bodies/context.ts",
      "message-bodies/message-body-content.tsx",
      "ui-message.tsx",
      "sdk-attachment.tsx",
    ].map((file) => resolve(root, file)),
  )
  const modules = new Map<string, any>()
  function load(file: string): any {
    if (modules.has(file)) return modules.get(file)
    const output: Record<string, any> = {}
    modules.set(file, output)
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText
    const dependencies: Record<string, any> = {
      react,
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: react.Fragment },
      "../../../../../shared/ui-message": { uiLayout, uiChoiceWebColors },
      "../../../../../sdk/typescript/ui-message.ts": ui,
      "../../../shared/participant-name": { participantKey, participantName },
      "./sdk-display-model": { displayMessage, displayPending, mergeOutgoing },
      "./conversation-mentions": { searchText: () => "" },
      "./use-chat-viewport": { useChatViewport: () => ({ loadingBefore: false }) },
      "../contacts/sdk-directory": {
        unwrap: async (request: any) => {
          const result = await request
          if (!result.ok) throw Error(result.error.message)
          return result.data
        },
      },
      "@/components/motion/animated-toast-provider": {
        useAnimatedToast: () => ({ showToast() {} }),
      },
      "@/components/ui/dialog": dialogs,
      "@/lib/utils": {
        cn: (...args: any[]) => args.filter((v) => typeof v === "string").join(" "),
      },
      "@/lib/message-mentions": { formatMentionText: (value: string) => value },
      "../message-actions": {
        canForwardDesktopMessage: () => true,
        canCreateDesktopMessageTopic: () => false,
        canRevokeDesktopMessage: () => false,
        getDesktopMessageEditableBody: () => undefined,
      },
      "../../../../shared/message-link": { projectIdFromCardURL: () => undefined },
      "react-markdown": { default: chrome },
      "remark-gfm": { default: blank },
    }
    const require = (id: string) => {
      if (id in dependencies) return dependencies[id]
      if (id.startsWith(".")) {
        const base = resolve(dirname(file), id)
        const child = [base, base + ".ts", base + ".tsx"].find((name) => production.has(name))
        if (child) return load(child)
      }
      if (id.startsWith("@/components/") || id === "@hugeicons/core-free-icons") return uiChrome
      if (
        [
          "./components/chat-header",
          "./components/message-selection-toolbar",
          "./components/forward-message-dialog",
          "./sdk-composer",
          "./sdk-message-tools",
          "../message-copy-menu",
          "../message-reaction-chips",
          "../message-reaction-picker",
          "../topic-reply-preview",
          "../collapsible-message-content",
          "../sdk-conversation-tools",
          "./chart-body",
          "./media-body",
          "./rich-body",
          "./text-body",
          "@/features/rtc/meeting-message-card",
        ].includes(id)
      )
        return uiChrome
      if (id === "./utils") return { formatDateTime: (value: string) => value }
      throw Error("Missing dependency: " + id + " in " + file)
    }
    runInNewContext(code, { exports: output, require, window, crypto, queueMicrotask })
    return output
  }
  const { SdkConversation } = load(resolve(root, "sdk-conversation.tsx"))
  const room = {
    id: "room",
    title: "聊天",
    kind: "group",
    canRead: true,
    canSend: true,
    lastSeq: 1,
  } as ReadRoom
  const page: { messages: ReadMessage[]; source?: ReadMessage } = { messages: [] }
  const reader = {
    rooms: [room],
    view: { target, query: { mode: "latest" }, page },
    retry() {},
    select() {},
  }
  function render() {
    effects = []
    seen.clear()
    const nodes: Element[] = []
    function walk(node: any, where: string) {
      if (Array.isArray(node)) {
        node.forEach((n, i) => walk(n, where + "/" + (n?.key ?? i)))
        return
      }
      if (!node || typeof node !== "object") return
      if (node.type?.context) {
        const context = node.type.context,
          old = context.value
        context.value = node.props.value
        walk(node.props.children, where + "/provider")
        context.value = old
      } else if (typeof node.type === "function") {
        const previous = path,
          previousCursor = cursor
        path = where + "/" + node.type.name
        cursor = 0
        seen.add(path)
        walk(node.type(node.props), path)
        path = previous
        cursor = previousCursor
      } else {
        if (typeof node.type === "string") nodes.push(node)
        walk(node.props?.children, where + "/children")
      }
    }
    walk(
      jsx(SdkConversation, {
        reader,
        room,
        connection: { user: { id: "me", name: "我" } },
        theme: "light",
        conversations: [conversationRow(room)],
        composer: { current: null },
      }),
      "root",
    )
    for (const [key, slots] of cells)
      if (!seen.has(key)) {
        slots.forEach((slot) => slot.cleanup?.())
        cells.delete(key)
      }
    effects.forEach((effect) => effect())
    return nodes
  }
  function dispose() {
    for (const slots of cells.values()) slots.forEach((slot) => slot.cleanup?.())
    cells.clear()
  }
  return { render, page, room, target, votes, acquisitions, releases, dispose }
}

const imageId = "11111111-1111-4111-8111-111111111111",
  iconId = "22222222-2222-4222-8222-222222222222"
const choiceBody: ReadMessage["rich"] = {
  type: "ui",
  version: 1,
  blocks: [
    {
      type: "choice",
      title: "选择",
      selection: "single",
      options: [
        { id: "a", label: "今天" },
        { id: "b", label: "明天" },
      ],
    },
  ],
}
function row(fields: Partial<ReadMessage> = {}): ReadMessage {
  return {
    id: "message",
    seq: 1,
    kind: "summary",
    author: "应用",
    time: "2026-01-01T00:00:00Z",
    mine: false,
    text: "选择",
    senderType: "app",
    rich: choiceBody,
    uiChoice: { answer: [], status: "ready" },
    details: {
      canReact: true,
      canForward: true,
      canStartTopic: true,
      canRevoke: false,
      reactions: [],
    },
    ...fields,
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test("正式桌面聊天链路提交 UI 选择，并通过新快照展示确认答案", async (t) => {
  const f = fixture()
  t.after(f.dispose)
  f.page.messages = [row()]
  let nodes = f.render()
  const radio = nodes.find(
    (n) => n.type === "input" && n.props.value !== "b" && n.props.type === "radio",
  )!
  assert.ok(radio)
  assert.equal(radio.props.disabled, false)
  radio.props.onChange()
  nodes = f.render()
  const submit = nodes.find((n) => n.type === "button" && n.props.children === "提交选择")!
  assert.ok(submit)
  assert.equal(submit.props.disabled, false)
  submit.props.onClick()
  await tick()
  assert.deepEqual(JSON.parse(JSON.stringify(f.votes)), [
    { ...f.target, messageId: "message", optionIds: ["a"] },
  ])
  f.page.messages = [row({ uiChoice: { answer: ["b"], status: "ready" } })]
  nodes = f.render()
  const options = nodes.filter((n) => n.type === "input" && n.props.type === "radio")
  assert.equal(options[0].props.checked, false)
  assert.equal(options[1].props.checked, true)
  assert.ok(options.every((n) => n.props.disabled))
  assert.ok(nodes.some((n) => n.props.children === "已提交选择"))
})

test("正式桌面聊天失去发言权限、待校准或话题来源时不可提交 UI 选择", (t) => {
  const f = fixture()
  t.after(f.dispose)
  f.page.messages = [row()]
  f.room.canSend = false
  const locked = () => {
    const options = f.render().filter((n) => n.type === "input")
    assert.equal(options.length, 2)
    assert.ok(options.every((n) => n.props.disabled))
  }
  locked()
  f.room.canSend = true
  f.page.messages = [row({ uiChoice: { answer: [], status: "loading" } })]
  locked()
  f.page.messages = []
  f.page.source = row()
  locked()
  assert.deepEqual(f.votes, [])
})

test("正式桌面转发详情中的 UI 选择保持只读", (t) => {
  const f = fixture()
  t.after(f.dispose)
  f.page.messages = [
    row({
      rich: undefined,
      uiChoice: undefined,
      bundle: [{ author: "应用", time: "", text: "转发选择", kind: "summary", rich: choiceBody }],
    }),
  ]
  const record = f
    .render()
    .find((n) => n.type === "button" && n.props["aria-label"]?.startsWith("[聊天记录]"))!
  record.props.onClick()
  const nodes = f.render(),
    options = nodes.filter((n) => n.type === "input")
  assert.equal(options.length, 2)
  assert.ok(options.every((n) => n.props.disabled))
  assert.equal(
    nodes.some((n) => n.type === "button" && n.props.children === "提交选择"),
    false,
  )
  assert.deepEqual(f.votes, [])
})

test("正式桌面 UI 图片、图标和嵌套转发使用当前视图的授权键并释放租约", async (t) => {
  const f = fixture()
  t.after(f.dispose)
  const rich: ReadMessage["rich"] = {
    type: "ui",
    version: 1,
    blocks: [
      { type: "image", file_id: imageId, width: 100, height: 100, alt: "图片" },
      { type: "link", title: "链接", url: "https://example.com", icon_file_id: iconId },
    ],
  }
  const uiAssets = {
    [imageId]: { key: "image-key", kind: "image" as const, name: "图片" },
    [iconId]: { key: "icon-key", kind: "image" as const, name: "图标" },
  }
  f.page.messages = [row({ rich, uiAssets })]
  f.render()
  await tick()
  assert.deepEqual(
    f.acquisitions.map((r) => [r.targetId, r.viewId, r.key]),
    [
      ["account", "view", "image-key"],
      ["account", "view", "icon-key"],
    ],
  )
  assert.equal(f.render().filter((n) => n.type === "img").length, 2)
  f.page.messages = [
    row({
      rich: undefined,
      uiAssets: undefined,
      uiChoice: undefined,
      bundle: [
        {
          author: "应用",
          time: "",
          text: "转发",
          kind: "summary",
          bundle: [{ author: "应用", time: "", text: "正文", kind: "summary", rich, uiAssets }],
        },
      ],
    }),
  ]
  let nodes = f.render()
  assert.equal(f.releases.length, 2)
  for (let depth = 0; depth < 2; depth++) {
    const records = nodes.filter(
      (n) => n.type === "button" && n.props["aria-label"]?.startsWith("[聊天记录]"),
    )
    records.at(-1)!.props.onClick()
    nodes = f.render()
  }
  await tick()
  assert.equal(f.acquisitions.length, 4)
  assert.equal(f.render().filter((n) => n.type === "img").length, 2)
  f.page.messages = []
  f.render()
  assert.equal(f.releases.length, 4)
})
