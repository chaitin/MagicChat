import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { watchActiveAccountMeeting } from "../../shared/meeting-presence.ts"

const code = ts.transpileModule(
  await readFile(new URL("../src/renderer/features/rtc/rtc-provider.tsx", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const meeting = (id: string) => ({
  id,
  media_mode: "video",
  status: "active",
  ended_at: null,
  lease: { session_id: id, connection_id: "other-device" },
  connections: [{ id: "other-device", status: "connected", connection_phase: "connected" }],
})
const page = (id: string) => ({ sessions: [meeting(id)] })

test("desktop expires unconfirmed presence during an outage and restores it from a fresh report", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 0 })
  const changes: unknown[] = []
  let unavailable = false
  let response: unknown = page("active")
  const watch = watchActiveAccountMeeting(
    async <T>() => {
      if (unavailable) throw new Error("offline")
      return response as T
    },
    (meeting) => changes.push(meeting),
    { maxStaleMs: 30000 },
  )
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  try {
    await flush()
    assert.equal((changes.at(-1) as any).id, "active")
    unavailable = true
    t.mock.timers.tick(25000)
    await flush()
    assert.equal((changes.at(-1) as any).id, "active", "short outages keep the confirmed report")
    t.mock.timers.tick(5000)
    await flush()
    assert.equal(changes.at(-1), null)
    unavailable = false
    response = page("current")
    watch.refresh()
    await flush()
    assert.equal((changes.at(-1) as any).id, "current")
    response = { sessions: [] }
    watch.refresh()
    await flush()
    assert.equal(changes.at(-1), null, "a confirmed end removes the banner immediately")
  } finally {
    watch.stop()
    t.mock.timers.reset()
  }
})

function harness() {
  const states: any[] = [],
    memos: any[] = [],
    effects: any[] = []
  let stateIndex = 0,
    memoIndex = 0,
    effectIndex = 0,
    context: any
  let pending: (() => void)[] = []
  let refreshConfiguration!: () => Promise<void>
  const listeners = new Map<string, Set<() => void>>()
  const opened: any[] = []
  const exports: any = {}
  let launch = {
    enabled: true,
    url: "https://meet.example",
    identity_origin: "https://chat.example",
  }
  let read: unknown = page("old-meeting")
  let unavailable = false,
    reads = 0
  const request = async (path: string) => {
    if (path === "/rtc/launch") {
      if (unavailable) throw new Error("network unavailable")
      return { ...launch }
    }
    reads++
    return read
  }
  const jsx = (type: any, props: any) => ({ type, props })
  runInNewContext(code, {
    exports,
    URL,
    URLSearchParams,
    window: {
      setInterval(fn: typeof refreshConfiguration) {
        refreshConfiguration = fn
        return 1
      },
      clearInterval() {},
      addEventListener(name: string, fn: () => void) {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name)!.add(fn)
      },
      removeEventListener(name: string, fn: () => void) {
        listeners.get(name)?.delete(fn)
      },
      desktop: {
        accountData: { onChanged: () => () => {} },
        meetingPreferences: async () => ({}),
        openMeeting: async (value: unknown) => {
          opened.push(value)
          return { ok: true }
        },
      },
    },
    require(name: string) {
      if (name === "react")
        return {
          createContext: () => ({ Provider: "Provider" }),
          useContext: () => context,
          useState(initial: unknown) {
            const index = stateIndex++
            if (!(index in states)) states[index] = initial
            return [
              states[index],
              (value: unknown) => {
                states[index] = value
              },
            ]
          },
          useMemo(fn: () => unknown, deps: unknown[]) {
            const index = memoIndex++,
              previous = memos[index]
            if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i])))
              memos[index] = { deps, value: fn() }
            return memos[index].value
          },
          useEffect(fn: () => (() => void) | void, deps: unknown[]) {
            const index = effectIndex++,
              previous = effects[index]
            if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i])))
              pending.push(() => {
                previous?.cleanup?.()
                effects[index] = { deps, cleanup: fn() }
              })
          },
        }
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx }
      if (name.endsWith("/meeting-presence")) return { watchActiveAccountMeeting }
      if (name === "./meeting-presence-banner")
        return { MeetingPresenceBanner: "MeetingPresenceBanner" }
      if (name === "./meeting-notification-settings")
        return { MeetingNotificationSettings: "Settings" }
      if (name === "lucide-react" || name.endsWith("/dropdown-menu") || name.endsWith("/button"))
        return {}
      throw new Error(name)
    },
  })
  function render() {
    stateIndex = memoIndex = effectIndex = 0
    pending = []
    context = exports.RTCProvider({ request, targetId: "account", children: null }).props.value
    pending.forEach((effect) => effect())
  }
  render()
  return {
    opened,
    render,
    get reads() {
      return reads
    },
    get ongoing() {
      return context?.ongoing ?? null
    },
    banner: () => exports.RTCActiveMeetingBanner().props,
    nextRead(value: unknown) {
      read = value
    },
    async settle() {
      for (let i = 0; i < 3; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        render()
      }
    },
    async configure(change: Partial<typeof launch> = {}) {
      launch = { ...launch, ...change }
      await refreshConfiguration()
      render()
    },
    async failConfiguration() {
      unavailable = true
      try {
        await refreshConfiguration()
        render()
      } finally {
        unavailable = false
      }
    },
    focus() {
      listeners.get("focus")?.forEach((listener) => listener())
    },
    stop() {
      effects.forEach((effect) => effect.cleanup?.())
    },
  }
}

test("desktop removes cached presence on disable and requires a fresh report after re-enable", async () => {
  const h = harness()
  try {
    await h.settle()
    assert.equal(h.ongoing.id, "old-meeting")
    const stale = deferred<ReturnType<typeof page>>()
    h.nextRead(stale.promise)
    h.focus()
    await h.settle()
    await h.configure({ enabled: false })
    assert.equal(h.ongoing, null)
    assert.equal(h.banner().meeting, null, "the disabled module must remove its banner")
    const fresh = deferred<ReturnType<typeof page>>()
    h.nextRead(fresh.promise)
    await h.configure({ enabled: true })
    assert.equal(h.ongoing, null, "re-enabling must not revive cached presence")
    stale.resolve(page("stale-meeting"))
    await h.settle()
    assert.equal(h.ongoing, null, "a stopped watch cannot republish its pending read")
    fresh.resolve(page("new-meeting"))
    await h.settle()
    assert.equal(h.banner().meeting.id, "new-meeting")
    h.banner().onOpen("new-meeting")
    assert.equal(h.opened.at(-1).path, "/meetings/new-meeting")
  } finally {
    h.stop()
  }
})

test("desktop resets presence on service or identity changes while preserving it across unchanged config and transient failures", async () => {
  const h = harness()
  try {
    await h.settle()
    const reads = h.reads
    await h.configure()
    assert.equal(h.ongoing.id, "old-meeting")
    assert.equal(h.reads, reads, "unchanged configuration keeps its watcher")
    await h.failConfiguration()
    assert.equal(h.ongoing.id, "old-meeting")
    for (const change of [
      { url: "https://new-meet.example" },
      { identity_origin: "https://new-chat.example" },
      { url: "https://meet.example" },
    ]) {
      const fresh = deferred<ReturnType<typeof page>>()
      h.nextRead(fresh.promise)
      await h.configure(change)
      assert.equal(h.ongoing, null, "the old configuration's presence is immediately hidden")
      assert.equal(h.banner().meeting, null)
      fresh.resolve(page("current-meeting"))
      await h.settle()
      assert.equal(h.banner().meeting?.id, "current-meeting")
    }
  } finally {
    h.stop()
  }
})
