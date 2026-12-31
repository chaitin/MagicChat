import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"
import * as history from "../src/features/conversation/history/history.ts"
import * as source from "../src/features/conversation/history/history-page-source.ts"
import * as search from "../src/features/conversation/history/message-search.ts"
import { createMessageTail } from "../../shared/message-tail.ts"

const tick = () => new Promise((resolve) => setImmediate(resolve))
type Slot = { value?: any; deps?: unknown[]; cleanup?: () => void }

// Keep hook state across renders and run all cleanups before new effect setups.
function fixture(anchor = "") {
  const slots: Slot[] = []
  let cursor = 0
  let effects: { slot: Slot; fn: () => any; deps: unknown[] }[] = []
  const slot = () => (slots[cursor++] ??= {})
  const changed = (a: unknown[] | undefined, b: unknown[]) =>
    !a || a.length !== b.length || b.some((value, i) => !Object.is(value, a[i]))
  const react = {
    useState(initial: any) {
      const s = slot()
      if (!("value" in s)) s.value = typeof initial === "function" ? initial() : initial
      return [s.value, (next: any) => { s.value = typeof next === "function" ? next(s.value) : next }]
    },
    useRef(initial: any) { return slot().value ??= { current: initial } },
    useCallback(fn: any, deps: unknown[]) { return react.useMemo(() => fn, deps) },
    useMemo(fn: () => any, deps: unknown[]) {
      const s = slot()
      if (changed(s.deps, deps)) { s.value = fn(); s.deps = deps }
      return s.value
    },
    useEffect(fn: () => any, deps: unknown[]) {
      const s = slot()
      if (changed(s.deps, deps)) effects.push({ slot: s, fn, deps })
    },
  }
  const listeners = new Set<(event: any) => void>()
  const calls: { method: string; window: number; query: any }[] = []
  const counts = { opened: 0, released: 0, subscribed: 0, closed: 0 }
  const row = (seq: number, conversationId: string) => ({
    id: String(seq), conversation_id: conversationId, conversationId, seq,
    sendStatus: "sent", created_at: "2026-12-01T00:00:00Z",
    body: { type: "text", content: "测试" }, sender: { id: "me", type: "user" },
  })
  async function read(method: string, window: number, query: any) {
    calls.push({ method, window, query })
    const seqs = method === "locate" ? [100, 80] :
      [120, 100, 80, 60, 40, 20, 1].filter((seq) => seq < (query.beforeSeq ?? Infinity)).slice(0, 2)
    return {
      messages: seqs.map((seq) => row(seq, query.conversationId)),
      hasMoreBefore: seqs.at(-1)! > 1, hasMoreAfter: false, targetIndex: 0,
    }
  }
  function makeClient() {
    return {
      messages: {
        list: (query: any) => read("list", 0, query),
        locate: (query: any) => read("locate", 0, query),
        observeUIWindow() {
          const id = ++counts.opened
          let closed = false
          return Object.assign(() => { closed = true; counts.released++ }, {
            list(query: any) { assert.ok(!closed, "read through a closed UI window"); return read("list", id, query) },
            locate(query: any) { assert.ok(!closed, "read through a closed UI window"); return read("locate", id, query) },
          })
        },
      },
      subscribe(fn: (event: any) => void) {
        counts.subscribed++
        listeners.add(fn)
        return () => { counts.closed++; listeners.delete(fn) }
      },
      attachments: {},
      state: { current: () => ({ online: false, lifecycle: "active", connection: "offline" }) },
      sync: async () => ({ failed: [] }),
      contacts: { getUsers: async () => [], getApps: async () => [] },
    }
  }
  const input = { client: makeClient(), conversation: { id: "room", lastMessageSeq: 120 }, anchor, active: true }
  const dependencies: Record<string, unknown> = {
    react, "expo-image": { Image: {} },
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "../../../../../shared/message-tail": { createMessageTail },
    "@/diagnostics/mobile-perf": { measureMobilePerf: (_: string, fn: () => any) => fn() },
    "@/diagnostics/mobile-memory": { trackResource: () => {} },
    "./pending-previews": {
      previewTargets: () => new Set(), pendingPreviews: () => ({ update() {}, close() {} }),
    },
    "./history-page-source": source, "./history": history, "./message-search": search,
    "@/features/conversation/topic/topic-actions": { topicSource: () => undefined },
    "@/domain/messages/message-presenter": {
      createHistoryPresenter: () => () => [], collectMessageUserIds: () => [],
      createMessageMentionLabelResolver: () => () => undefined,
    },
  }
  const code = ts.transpileModule(readFileSync(
    new URL("../src/features/conversation/history/use-history.ts", import.meta.url), "utf8",
  ), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {} as { useSDKHistory: (...args: any[]) => any }
  runInNewContext(code, { exports, require: (id: string) => dependencies[id] ?? {} })
  function render() {
    cursor = 0
    effects = []
    const result = exports.useSDKHistory(
      { client: input.client, account: { userId: "me", user: { name: "Me" } } },
      input.conversation, input.anchor, input.active,
    )
    effects.forEach(({ slot }) => slot.cleanup?.())
    effects.forEach(({ slot, fn, deps }) => { slot.deps = deps; slot.cleanup = fn() })
    return result
  }
  const dispose = () => slots.forEach((slot) => slot.cleanup?.())
  return { input, render, dispose, counts, calls, listeners, makeClient }
}

for (const platform of ["Android", "iOS"]) {
  for (const anchor of ["", "100"]) {
    const mode = anchor ? "located" : "latest"
    test(`${platform}: ${mode} routed preview keeps paging while choice observation is released`, async () => {
      const f = fixture(anchor)
      try {
        f.render()
        await tick()
        assert.equal(f.counts.opened, 1)
        assert.equal(f.listeners.size, 1)
        assert.ok(f.calls.every((call) => call.window === 1))
        f.input.active = false
        const history = f.render()
        assert.equal(f.counts.released, 1)
        assert.equal(f.counts.closed, 0)
        const next = await history.fetchOlder()
        assert.equal(next.isError, false)
        assert.ok(next.messages.some((row: any) => row.seq === 60))
        assert.equal(f.calls.at(-1)?.window, 0)
        const more = await f.render().fetchOlder()
        assert.equal(more.isError, false)
        assert.ok(more.messages.some((row: any) => row.seq === 20))
        const before = f.calls.length
        f.input.active = true
        f.render()
        await tick()
        assert.equal(f.counts.opened, 2)
        assert.equal(f.counts.subscribed, 1)
        assert.ok(f.calls.length > before, "refocus re-enrolls the displayed choices")
        assert.ok(f.calls.slice(before).every((call) => call.window === 2))
        if (!anchor) {
          assert.deepEqual(f.calls.slice(before).map((call) => call.query.beforeSeq), [undefined, 100, 60])
          assert.ok(f.calls.slice(before).every((call) => call.query.localOnly))
        }
      } finally { f.dispose() }
      assert.equal(f.counts.released, 2)
      assert.equal(f.counts.closed, 1)
      assert.equal(f.listeners.size, 0)
    })

    test(`${platform}: ${mode} preview still reacts to access revocation while blurred`, async () => {
      const f = fixture(anchor)
      try {
        f.render()
        await tick()
        f.input.active = false
        f.render()
        for (const listener of f.listeners) listener({ name: "members.revoked", data: { groupId: "room" } })
        assert.equal((await f.render().fetchOlder()).isError, true)
        assert.equal(f.render().confirmed.length, 0)
        const before = f.calls.length
        f.input.active = true
        f.render()
        await tick()
        assert.equal(f.calls.length, before, "refocus cannot revive a revoked reader")
      } finally { f.dispose() }
    })
  }

  test(`${platform}: reader identity changes and unmount release subscriptions and UI windows`, async () => {
    const f = fixture()
    try {
      f.render()
      await tick()
      const changes = [
        () => { f.input.conversation = { id: "other", lastMessageSeq: 120 } },
        () => { f.input.anchor = "100" },
        () => { f.input.client = f.makeClient() },
        () => { f.render().onRetry() },
      ]
      for (const change of changes) {
        const before = f.counts.opened
        change()
        f.render()
        await tick()
        assert.equal(f.counts.opened, before + 1)
        assert.equal(f.counts.released, before)
        assert.equal(f.counts.closed, before)
        assert.equal(f.listeners.size, 1)
      }
    } finally { f.dispose() }
    assert.equal(f.counts.opened, f.counts.released)
    assert.equal(f.counts.subscribed, f.counts.closed)
  })
}

test("latest-message recovery reads through the active UI observation window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 })
  const f = fixture()
  try {
    f.render()
    await tick()
    const before = f.calls.length
    f.input.conversation.lastMessageSeq = 140
    f.render()
    t.mock.timers.tick(500)
    await tick()
    assert.ok(f.calls.length > before, "a newer summary checks the latest local page")
    assert.ok(f.calls.slice(before).every(call => call.window === 1), "recovery retains choice observation")
    assert.equal(f.counts.opened, 1)
    f.input.active = false
    f.render()
    const stopped = f.calls.length
    t.mock.timers.tick(3000)
    await tick()
    assert.equal(f.calls.length, stopped, "a blurred route stops recovery reads")
  } finally { f.dispose() }
})
