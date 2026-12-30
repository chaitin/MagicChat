import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import type { DirectoryEntry, DirectoryUserProfile } from "../src/adapters/sdk/contracts.ts"
import * as model from "../src/features/contacts/directory/directory-model.ts"

// 驱动真实路由、订阅和列表，只替换导航焦点、原生组件和 SDK 数据源。
function screen(now = Date.now) {
  let cursor = 0, focused = true
  const slots: any[] = []
  const commits: (() => void)[] = []
  function effect(fn: () => void | (() => void), deps: unknown[]) {
    const i = cursor++, last = slots[i]
    if (last && deps.every((value, j) => last.deps[j] === value)) return
    commits.push(() => {
      last?.cleanup?.()
      slots[i] = { deps, cleanup: fn() }
    })
  }
  const jsx = (type: unknown, props: any) => ({ type, props })
  const modules: Record<string, unknown> = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useEffect: effect,
      useRef: (current: unknown) => slots[cursor++] ??= { current },
      useMemo: (fn: () => unknown) => fn(),
      useCallback(fn: Function, deps: unknown[]) {
        const i = cursor++, last = slots[i]
        if (!last || deps.some((v, j) => v !== last.deps[j])) slots[i] = { fn, deps }
        return slots[i].fn
      },
      useState(initial: unknown) {
        const i = cursor++
        if (!(i in slots)) slots[i] = initial
        return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v }]
      },
    },
    "expo-router": {
      useFocusEffect: (fn: () => void) => effect(() => { if (focused) fn() }, [fn, focused]),
      useLocalSearchParams: () => ({}), useRouter: () => ({}),
    },
    "react-native": {
      StyleSheet: { create: (s: unknown) => s }, PixelRatio: { roundToNearestPixel: Math.round }, Platform: { OS: "android" },
    },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }) },
    "@/adapters/sdk/target": { sdkAvatarServer: () => ({}) },
    "@/features/contacts/live-presence": { PresenceWatch: {} },
    "@/features/contacts/contact-directory-model": { buildDirectorySections: () => [] },
    "./directory-model": model,
  }
  function load(name: string) {
    const code = readFileSync(new URL("../src/" + name + ".tsx", import.meta.url), "utf8")
    const js = ts.transpileModule(code, { fileName: name + ".tsx", compilerOptions: {
      target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
    } }).outputText
    const api: Record<string, Function> = {}
    runInNewContext(js, { exports: api, require: (id: string) => modules[id] ?? {}, AbortController, Date: { now } })
    modules["@/" + name] = api
    return api
  }
  load("features/contacts/directory/directory-browser")
  const { SDKContacts } = load("navigation/directory-routes")
  const { ContactsView } = load("features/contacts/contacts-view")
  const { ContactDirectoryList } = load("features/contacts/contact-directory-list")
  function render(book: ReturnType<typeof directory>, focus = true) {
    cursor = 0
    focused = focus
    const session = { account: { userId: "self" }, client: { contacts: book, presence: {} } }
    const page = SDKContacts({ session }).props.children.props
    const list = ContactsView(page).props.children.props
    const native = ContactDirectoryList(list).props.children.props.children({}).props
    commits.splice(0).forEach((fn) => fn())
    return { ...native, contacts: page.contacts, empty: native.ListEmptyComponent.props }
  }
  return Object.assign(render, {
    unmount() {
      for (const slot of slots) slot?.cleanup?.()
      slots.length = 0
    },
  })
}

function directory(getUsers: () => Promise<DirectoryUserProfile[]> = async () => []) {
  const requests: ReturnType<typeof Promise.withResolvers<void>>[] = []
  const subscriptions: { rows: (values: DirectoryEntry[]) => void; fail: (error: unknown) => void; stopped: boolean }[] = []
  return {
    requests, subscriptions,
    watch(_: unknown, rows: (values: DirectoryEntry[]) => void, fail: (error: unknown) => void) {
      const sub = { rows, fail, stopped: false }
      subscriptions.push(sub)
      return () => { sub.stopped = true }
    },
    getUsers,
    refresh() {
      const request = Promise.withResolvers<void>()
      requests.push(request)
      return request.promise
    },
  }
}

const user = { type: "user", id: "one", name: "甲" } as const

test("短时间返回不重复查邮箱；重新校验时保留原邮箱，失权、移除和跨账号不得沿用", async () => {
  const render = screen()
  const lookups: ReturnType<typeof Promise.withResolvers<DirectoryUserProfile[]>>[] = []
  const book = directory(() => {
    const lookup = Promise.withResolvers<DirectoryUserProfile[]>()
    lookups.push(lookup)
    return lookup.promise
  })
  const profile = { ...user, version: 1, nickname: "", email: "a@example.test", phone: "", inDirectory: true }
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  render(book)
  const source = book.subscriptions[0]
  source.rows([user])
  book.requests[0].resolve()
  lookups[0].resolve([profile])
  await tick()
  render(book, false)
  assert.equal(render(book).contacts.users[0].email, profile.email)
  assert.equal(lookups.length, 1)

  source.rows([{ ...user, name: "新姓名" }])
  const updated = render(book).contacts.users[0]
  assert.equal(updated.name, "新姓名")
  assert.equal(updated.email, profile.email)
  lookups[1].reject({ code: "offline" })
  await tick()
  assert.equal(render(book).contacts.users[0].email, profile.email)

  source.rows([user])
  lookups[2].resolve([{ ...profile, inDirectory: false }])
  await tick()
  assert.equal(render(book).contacts.users[0].email, "")
  source.rows([user])
  source.rows([])
  lookups[3].resolve([profile])
  await tick()
  assert.equal(render(book).contacts.users.length, 0)
  source.rows([user])
  assert.equal(render(book).contacts.users[0].email, "")
  lookups[4].resolve([profile])
  await tick()
  assert.equal(render(book).contacts.users[0].email, profile.email)
  const other = directory()
  render(other)
  other.subscriptions[0].rows([user])
  assert.equal(render(other).contacts.users[0].email, "")
})

test("从成功时起五分钟内不重复刷新，手动下拉不受限，失败和反复进入不延长间隔", async () => {
  let now = 0
  const render = screen(() => now), book = directory()
  assert.equal(render(book, false).empty.loading, true)
  assert.equal(book.requests.length, 0)
  render(book)
  const source = book.subscriptions[0]
  source.rows([user, { type: "app", id: "unknown", name: "", pending: true }])
  const cached = render(book)
  assert.equal(cached.contacts.users[0].name, "甲")
  assert.equal(cached.refreshing, false)
  cached.onRefresh()
  assert.equal(book.requests.length, 1)
  now = 10_000
  book.requests[0].resolve()
  await Promise.resolve()
  source.rows([{ ...user, name: "乙" }])
  const updated = render(book)
  assert.equal(updated.contacts.users[0].name, "乙")
  assert.equal(book.requests.length, 1)
  now += 60_000
  render(book, false)
  render(book)
  assert.equal(book.requests.length, 1)
  updated.onRefresh()
  updated.onRefresh()
  assert.equal(render(book).refreshing, true)
  assert.equal(book.requests.length, 2)
  book.requests[1].reject(Error("offline"))
  await Promise.resolve()
  const failed = render(book)
  assert.equal(failed.refreshing, false)
  assert.equal(failed.contacts.users[0].name, "乙")
  assert.equal(failed.ListHeaderComponent.props.children[1].props.message, undefined)
  now = 309_999
  render(book, false)
  render(book)
  assert.equal(book.requests.length, 2)
  now = 310_000
  render(book)
  assert.equal(book.requests.length, 2)
  render(book, false)
  render(book)
  assert.equal(book.requests.length, 3)
  assert.equal(book.subscriptions.length, 1)
})

test("有效空目录也遵守五分钟间隔，手动刷新成功后重新计时", async () => {
  let now = 0
  const render = screen(() => now), book = directory()
  render(book)
  book.subscriptions[0].rows([])
  book.requests[0].resolve()
  await Promise.resolve()
  now = 240_000
  render(book).onRefresh()
  book.requests[1].resolve()
  await Promise.resolve()
  now = 300_000
  render(book, false)
  assert.equal(render(book).empty.message, "暂无联系人")
  assert.equal(book.requests.length, 2)
  now = 540_000
  render(book, false)
  render(book)
  assert.equal(book.requests.length, 3)
})

test("首次刷新失败后下次进入仍刷新，其他账号不共享成功时间", async () => {
  const render = screen(), a = directory(), b = directory()
  render(a)
  a.subscriptions[0].rows([user])
  a.requests[0].reject(Error("offline"))
  await Promise.resolve()
  render(a, false)
  render(a)
  assert.equal(a.requests.length, 2)
  a.requests[1].resolve()
  await Promise.resolve()
  render(b)
  assert.equal(b.requests.length, 1)
})

test("同一实例重新挂载沿用成功时间，但本地目录缺失时必须重新取一次", async () => {
  const render = screen(), book = directory()
  render(book)
  book.subscriptions[0].rows([user])
  book.requests[0].resolve()
  await Promise.resolve()
  render.unmount()
  render(book)
  assert.equal(book.requests.length, 1)
  book.subscriptions[1].fail({ code: "directory_not_ready" })
  assert.equal(book.requests.length, 2)
  book.subscriptions[1].rows([user])
  assert.equal(render(book).contacts.users.length, 1)
})

test("先收到刷新失败不闪错，无本地目录时只有中性提示，下拉成功后区分真正的空列表", async () => {
  const render = screen(), book = directory()
  render(book)
  book.requests[0].reject(Error("offline"))
  await Promise.resolve()
  assert.equal(render(book).empty.message, "正在加载通讯录")
  book.subscriptions[0].fail({ code: "directory_not_ready" })
  const failed = render(book)
  assert.equal(failed.empty.message, "通讯录暂时无法加载")
  assert.equal(book.requests.length, 1)
  failed.onRefresh()
  assert.equal(render(book).refreshing, true)
  book.requests[1].resolve()
  await Promise.resolve()
  assert.equal(render(book).empty.message, "正在加载通讯录")
  book.subscriptions[0].rows([])
  assert.equal(render(book).empty.message, "暂无联系人")
  assert.equal(book.requests.length, 2)
})

test("目录只有待补齐用户时等待资料；切换账号后旧查询和旧刷新不能覆盖当前账号", async () => {
  const render = screen(), a = directory(), b = directory()
  render(a)
  a.subscriptions[0].rows([{ ...user, pending: true }])
  a.requests[0].resolve()
  await Promise.resolve()
  assert.equal(render(a).empty.message, "正在加载通讯录")
  a.subscriptions[0].rows([user])
  render(a).onRefresh()
  assert.equal(render(b).contacts.users.length, 0)
  assert.equal(a.subscriptions[0].stopped, true)
  a.subscriptions[0].rows([user])
  a.requests[1].reject(Error("closed"))
  await Promise.resolve()
  assert.equal(render(b).contacts.users.length, 0)
  assert.equal(b.requests.length, 1)
})
