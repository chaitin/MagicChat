import * as meetingHome from "../../shared/meeting-home.ts"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

for (const host of ["desktop"]) {
  test(`${host} hides every meeting entry until configured and refreshes after clearing`, async () => {
    const source = await readFile(
      new URL(
        host === "web"
          ? "../../web/src/features/rtc/rtc-provider.tsx"
          : "../src/renderer/features/rtc/rtc-provider.tsx",
        import.meta.url,
      ),
      "utf8",
    )
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText
    let cursor = 0,
      context: any = null
    const states: any[] = [],
      effects: any[] = [],
      opened: string[] = []
    const listeners = new Map<string, () => void>()
    let configurationChanged: ((event: any) => void) | undefined
    const emitConfiguration = () => configurationChanged?.({ targetId: "target", meetingConfiguration: launch })
    const jsx = (type: any, props: any, key?: string) => ({ type, props, key })
    const exports: any = {}
    const launchContextSource = ts.transpileModule(
      await readFile(
        new URL("../../web/src/features/rtc/rtc-launch-context.ts", import.meta.url),
        "utf8",
      ),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
    ).outputText
    const launchContext: any = {}
    runInNewContext(code, {
      exports,
      URL,
      URLSearchParams,
      JSON,
      window: {
        setInterval() {
          assert.fail("Configuration polling belongs to the Rust core")
        },
        clearInterval() {},
        addEventListener(name: string, fn: () => void) {
          listeners.set(name, fn)
        },
        removeEventListener(name: string) {
          listeners.delete(name)
        },
        open(url: string) {
          opened.push(url)
        },
        desktop: {
          accountData: {
            onChanged(callback: (event: any) => void) {
              configurationChanged = callback
              return () => { configurationChanged = undefined }
            },
          },
          openMeeting: async (input: any) => {
            opened.push("https://meet.example" + input.path)
            return { ok: true }
          },
        },
      },
      require(name: string) {
        if (name.endsWith("/meeting-home")) return meetingHome
        if (name === "./meeting-presence-banner") return { MeetingPresenceBanner: "MeetingPresenceBanner" }
        if (name === "./rtc-launch-context") {
          if (!launchContext.MeetingLaunchContext)
            runInNewContext(launchContextSource, {
              exports: launchContext,
              URL,
              URLSearchParams,
              require(dependency: string) {
                if (dependency === "react")
                  return {
                    createContext: () => ({ Provider: "Provider" }),
                    useContext: () => context,
                  }
                throw new Error(dependency)
              },
            })
          return launchContext
        }
        if (name === "lucide-react") return { PhoneIcon: "PhoneIcon", VideoIcon: "VideoIcon" }
        if (name === "./meeting-notification-settings")
          return { MeetingNotificationSettings: "MeetingNotificationSettings" }
        if (name === "react")
          return {
            createContext: () => ({ Provider: "Provider" }),
            useContext: () => context,
            useMemo: (fn: () => unknown) => fn(),
            useState(initial: any) {
              const index = cursor++
              if (!(index in states)) states[index] = initial
              return [
                states[index],
                (value: any) => {
                  states[index] = typeof value === "function" ? value(states[index]) : value
                },
              ]
            },
            useEffect(fn: () => unknown) {
              if (effects.length < 3) effects.push(fn)
            },
          }
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx }
        if (name === "./meeting-frame") return { MeetingFrame: "MeetingFrame" }
        if (name.endsWith("/button")) return { Button: "Button" }
        if (name.endsWith("/dropdown-menu")) return { DropdownMenuItem: "MenuItem" }
        throw new Error(name)
      },
    })
    let launch = { url: "", enabled: false, identity_origin: "https://chat.example" }
    let unavailable = false
    const request = async () => {
      if (unavailable) throw new Error("network unavailable")
      return launch
    }
    const render = (transport = request) => {
      cursor = 0
      context = exports.RTCProvider({ children: null, request: transport, targetId: "target" })
        .props.value
    }
    const checkEntries = (visible: boolean) => {
      assert.equal(exports.RTCButtons({ conversationId: "chat", type: "group" }), null)
      assert.equal(exports.RTCButtons({ conversationId: "chat", type: "topic" }), null)
      if (visible) {
        const voice = exports.RTCButtons({ conversationId: "chat", type: "direct" })
        assert.equal(voice.type, "Button")
        assert.equal(voice.props["aria-label"], "语音通话")
      }
      for (const entry of [
        exports.RTCButtons({ conversationId: "chat", type: "direct" }),
        exports.RTCMeetingMenuItems({ conversations: [], selectedId: "chat" }),
        exports.RTCRecordButton({ sessionId: "meeting" }),
        exports.RTCNotificationSettings(),
      ])
        assert.equal(entry !== null, visible)
    }
    render()
    checkEntries(false)
    const cleanups = effects.map((effect) => effect())
    const cleanup = () => cleanups.forEach((stop) => stop?.())
    await new Promise<void>((resolve) => setImmediate(resolve))
    render()
    checkEntries(false)
    launch = { url: "https://meet.example", enabled: true, identity_origin: "https://chat.example" }
    await listeners.get("focus")!()
    render()
    checkEntries(true)
    const settings = exports.RTCNotificationSettings()
    launch = { ...launch, url: "https://new-meet.example" }
    emitConfiguration()
    render()
    const newServiceSettings = exports.RTCNotificationSettings()
    assert.notEqual(
      newServiceSettings.key,
      settings.key,
      "a service URL change must remount settings and reload preferences",
    )
    assert.equal(newServiceSettings.props.targetId, settings.props.targetId)
    launch = { ...launch, identity_origin: "https://new-chat.example" }
    emitConfiguration()
    render()
    assert.notEqual(
      exports.RTCNotificationSettings().key,
      newServiceSettings.key,
      "an identity provider change must reload preferences",
    )
    launch = { ...launch, url: "https://meet.example" }
    emitConfiguration()
    render()
    unavailable = true
    await listeners.get("focus")!()
    render()
    checkEntries(true) // A temporary failure must not erase confirmed entries.
    unavailable = false
    exports.RTCRecordButton({ sessionId: "meeting" }).props.onClick()
    await Promise.resolve()
    if (host === "desktop") assert.equal(opened[0], "https://meet.example/meetings/meeting")
    else {
      render()
      assert.equal(states[2]?.url, "https://meet.example/meetings/meeting")
    }
    render(async () => ({ ...launch, url: "", enabled: false }))
    checkEntries(false) // Never show the previous account's meeting address.
    render()
    launch = { ...launch, url: "", enabled: false }
    emitConfiguration()
    render()
    checkEntries(false)
    cleanup()
    assert.equal(configurationChanged, undefined)
    assert.equal(listeners.size, 0)
  })
}
