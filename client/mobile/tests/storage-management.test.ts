import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import { formatStorageSize } from "../src/features/storage/storage-model.ts"

test("formats approximate storage sizes", () => {
  assert.equal(formatStorageSize(0), "0 B")
  assert.equal(formatStorageSize(1536), "1.5 KB")
  assert.equal(formatStorageSize(1024 ** 2), "1.0 MB")
})

test("清理确认必须属于当前实例，换账号后旧弹窗和迟到的统计都失效", async () => {
  const source = readFileSync(
    new URL("../src/features/storage/storage-management-view.tsx", import.meta.url),
    "utf8",
  )
  const js = ts.transpileModule(source, {
    fileName: "storage.tsx",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  let cursor = 0
  const slots: unknown[] = []
  const effects: { fn: () => void | (() => void); deps: unknown[]; cleanup?: () => void }[] = []
  const commits: (() => void)[] = []
  function effect(fn: () => void | (() => void), deps: unknown[]) {
    const i = cursor++,
      old = effects[i]
    if (old && deps.every((v, j) => v === old.deps[j])) return
    commits.push(() => {
      old?.cleanup?.()
      effects[i] = { fn, deps, cleanup: fn() || undefined }
    })
  }
  function jsx(type: string, props: Record<string, any>) {
    return { type, props }
  }
  const modules: Record<string, unknown> = {
    react: {
      useRef(value: unknown) {
        return (slots[cursor++] ??= { current: value })
      },
      useState(value: unknown) {
        const i = cursor++
        if (!(i in slots)) slots[i] = value
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next
          },
        ]
      },
      useCallback: (fn: unknown, deps: unknown[]) => {
        const i = cursor++,
          old = slots[i] as { fn: unknown; dep: unknown } | undefined
        if (old && old.dep === deps[0]) return old.fn
        slots[i] = { fn, dep: deps[0] }
        return fn
      },
      useEffect: effect,
      useLayoutEffect: effect,
    },
    "react-native": { StyleSheet: { create: (s: unknown) => s } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/xgui": {
      XGUIActionSheet: "sheet",
      XGUIListItem: "item",
      useXGUIToast: () => ({ show() {} }),
      useXGUITheme: () => ({ colors: {} }),
    },
    "./storage-model": { formatStorageSize },
  }
  const api: Record<string, (props: unknown) => ReturnType<typeof jsx>> = {}
  runInNewContext(js, { exports: api, require: (k: string) => modules[k] ?? {}, AbortController })
  function render(service: unknown) {
    cursor = 0
    const tree = api.StorageManagementView({ service, onBack() {} })
    commits.splice(0).forEach((fn) => fn())
    const all: ReturnType<typeof jsx>[] = []
    function walk(node: ReturnType<typeof jsx>) {
      if (!node?.props) return
      all.push(node)
      ;[node.props.children].flat(3).forEach(walk)
    }
    walk(tree)
    return {
      sheet: all.find((n) => n.type === "sheet")!.props,
      row: (title: string) => all.find((n) => n.props.title === title && n.type === "item")?.props,
    }
  }
  const calls: string[] = []
  const make = (name: string) => ({
    actions: [],
    note: "仅清理缓存",
    readUsage: async () => ({
      rows: [{ label: name, clear: "image", count: 1, sizeBytes: 12 }],
      totalBytes: 12,
    }),
    clear: async () => {
      calls.push(name)
      return { failed: [] }
    },
  })
  const a = make("甲"),
    b = make("乙"),
    tick = () => new Promise((resolve) => setImmediate(resolve))
  render(a)
  await tick()
  render(a).row("甲")!.onPress()
  const old = render(a).sheet
  assert.equal(old.open, true)
  assert.deepEqual(calls, [])
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof a.readUsage>>>()
  a.readUsage = () => delayed.promise
  const stale = make("旧")
  stale.readUsage = a.readUsage
  render(stale)
  render(b)
  await tick()
  delayed.resolve({ rows: [{ label: "旧", clear: "image", count: 1, sizeBytes: 20 }], totalBytes: 20 })
  await tick()
  const latest = render(b)
  assert.equal(latest.sheet.open, false)
  assert.equal(latest.row("旧"), undefined)
  old.actions[0].onPress()
  assert.deepEqual(calls, [])
  latest.row("乙")!.onPress()
  const confirm = render(b).sheet.actions[0]
  confirm.onPress()
  confirm.onPress()
  await tick()
  assert.deepEqual(calls, ["乙"])
})
