import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as model from "@/core/server-model"

const js = ts.transpileModule(
  readFileSync(new URL("../src/providers/server-provider.tsx", import.meta.url), "utf8"),
  {
    fileName: "server-provider.tsx",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  },
).outputText
const officialServer = {
  id: model.OFFICIAL_SERVER_ID,
  name: "内置",
  url: "https://official.invalid",
  isBuiltIn: true,
}
const custom = { id: "one", name: "自定义", url: "https://one.invalid", isBuiltIn: false }
const saved = JSON.stringify({
  customServers: [custom],
  recentServerId: custom.id,
  selectedServerId: custom.id,
})

// 运行真实 Provider 的首次读取、状态提交和后续写回；只模拟 Hook 调度及持久层。
async function mount(storage: {
  value: string | null
  fail?: boolean
  writes: number
  failWrite?: boolean
  ignoreWrite?: boolean
  pause?: Promise<void>
}) {
  const slots: unknown[] = []
  const effects: (() => void)[] = []
  let cursor = 0
  const react = {
    createContext: () => ({ Provider: "context" }),
    useState(initial: unknown) {
      const i = cursor++
      if (!(i in slots)) slots[i] = initial
      return [
        slots[i],
        (v: unknown) => {
          slots[i] = typeof v === "function" ? v(slots[i]) : v
        },
      ]
    },
    useRef: (value: unknown) => (slots[cursor++] ??= { current: value }),
    useCallback(fn: unknown, deps: unknown[]) {
      const i = cursor++
      const previous = slots[i] as { fn: unknown; deps: unknown[] } | undefined
      if (previous && deps.every((dep, k) => Object.is(previous.deps[k], dep))) return previous.fn
      slots[i] = { fn, deps }
      return fn
    },
    useMemo: (fn: () => unknown) => fn(),
    useEffect(fn: () => void, deps: unknown[]) {
      const i = cursor++,
        old = slots[i] as unknown[] | undefined
      if (!old || deps.some((v, j) => v !== old[j])) effects.push(fn)
      slots[i] = deps
    },
  }
  const notices: string[] = []
  const toast = { show: ({ message }: { message: string }) => notices.push(message) }
  const modules: Record<string, unknown> = {
    "@/xgui": { useXGUIToast: () => toast },
    react,
    "react/jsx-runtime": { jsx: (_: unknown, props: { value: unknown }) => props.value },
    "@/config/server-config": { officialServer },
    "@/core/server-model": model,
    "@/adapters/sdk/preferences": { preferenceStrings: {
      async getItem() {
        if (storage.fail) throw Error("模拟读取失败")
        return storage.value
      },
      async setItem(key: string, value: string) {
        assert.equal(key, "@magicchat/servers/v1")
        storage.writes++
        if (storage.pause) await storage.pause
        if (storage.failWrite) throw Error("模拟写盘失败")
        if (storage.ignoreWrite) return
        storage.value = value
      },
    } },
  }
  const api: Record<string, Function> = {}
  runInNewContext(js, { exports: api, require: (id: string) => modules[id] ?? {} })
  function render() {
    cursor = 0
    const value = api.ServerProvider({ children: null })
    effects.splice(0).forEach((fn) => fn())
    return value
  }
  render()
  await new Promise((resolve) => setImmediate(resolve))
  return { current: render(), render, notices }
}

test("服务器读取失败或配置损坏时只用内置服务器，不能用默认状态覆盖本地配置", async () => {
  for (const value of [saved, "{", "", '{"customServers":"invalid"}', '{"customServers":[null]}']) {
    const storage = { value, fail: value === saved, writes: 0 }
    const { current, render } = await mount(storage)
    assert.equal(current.isHydrated, true)
    assert.equal(current.selectedServer.id, officialServer.id)
    current.markServerAsRecentlyUsed(officialServer.id)
    render()
    assert.equal(storage.writes, 0)
    assert.equal(storage.value, value)
    assert.equal((await current.addServer("新服务器", "https://two.invalid")).status, "unavailable")
    if (storage.fail) {
      storage.fail = false
      assert.equal((await mount(storage)).current.selectedServer.id, custom.id)
    }
  }
})

test("修改和删除仅更新服务器偏好，内置服务器不能删除", async () => {
  const { current, render } = await mount({ value: saved, writes: 0 })
  assert.equal((await current.updateServer(custom.id, "仅改名", custom.url)).status, "updated")
  assert.equal((await render().updateServer(custom.id, "重复", officialServer.url)).status, "duplicate")
  assert.equal(await current.removeServer(officialServer.id), false)
  assert.equal(render().servers.length, 2)
  const next = "https://new.invalid"
  assert.equal((await render().updateServer(custom.id, "变更", next)).status, "updated")
  assert.equal(render().selectedServer.url, next)
  assert.equal(await render().removeServer(custom.id), true)
  assert.equal(render().selectedServer.id, officialServer.id)
})

test("新安装或读取成功后，用户新增服务器仍可保存，已有自定义服务器不丢失", async () => {
  for (const value of [null, saved]) {
    const storage = { value, writes: 0 }
    const { current, render } = await mount(storage)
    assert.equal(storage.writes, 0)
    const added = await current.addServer("第二台", "https://two.invalid")
    assert.equal(added.status, "added")
    current.selectServer(added.server.id)
    render()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(storage.writes, 2)
    const reopened = (await mount(storage)).current
    assert.equal(reopened.selectedServer.id, added.server.id)
    assert.equal(reopened.servers.length, value ? 3 : 2)
  }
})

test("写入失败或读回不一致时不发布新增、修改和删除；原输入可直接重试", async () => {
  for (const failWrite of [true, false]) {
    const storage = { value: saved, writes: 0, failWrite, ignoreWrite: !failWrite }
    const { current, render } = await mount(storage)
    const add = () => current.addServer("第二台", "https://two.invalid")
    assert.equal((await add()).status, "save-failed")
    assert.equal(
      (await render().updateServer(custom.id, "新名称", "https://changed.invalid")).status,
      "save-failed",
    )
    assert.equal(await render().removeServer(custom.id), false)
    assert.equal(storage.value, saved)
    assert.equal(render().servers.length, 2)
    assert.equal(render().selectedServer.url, custom.url)
    storage.ignoreWrite = storage.failWrite = false
    assert.equal((await add()).status, "added")
    assert.equal((await mount(storage)).current.servers.length, 3)
  }
})

test("保存期间变更选择不会把旧地址写回；失败的选择可用相同操作重试", async () => {
  const gate = Promise.withResolvers<void>()
  const storage = { value: saved, writes: 0, failWrite: false, pause: gate.promise }
  const { current, render, notices } = await mount(storage)
  const pending = current.updateServer(custom.id, "新地址", "https://new.invalid")
  await Promise.resolve()
  assert.equal(render().selectedServer.url, custom.url)
  current.selectServer(officialServer.id)
  gate.resolve()
  assert.equal((await pending).status, "updated")
  await new Promise((resolve) => setImmediate(resolve))
  const reopened = (await mount(storage)).current
  assert.equal(reopened.selectedServer.id, officialServer.id)
  assert.equal(reopened.servers[1].url, "https://new.invalid")
  storage.failWrite = true
  render().selectServer(custom.id)
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(notices.at(-1)!, /未保存/)
  storage.failWrite = false
  render().selectServer(custom.id)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await mount(storage)).current.selectedServer.id, custom.id)
})
