import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

const code = ts.transpileModule(readFileSync(new URL("../src/features/rtc/system-picture-in-picture.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function harness(os: string, fabric = false) {
  const calls: unknown[][] = []
  let active = true
  let start: (() => Promise<boolean>) | undefined
  const timers: (() => void)[] = []
  let event: (value: unknown) => void = () => {}
  const exports: any = {}
  runInNewContext(code, { exports, setTimeout: (callback: () => void) => timers.push(callback), require: (name: string) => {
    if (name === "react-native") return { Platform: { OS: os } }
    if (name === "expo-modules-core") return { requireOptionalNativeModule: () => ({
      setIOSPictureInPictureAsync: fabric ? async (scope: string, enabled: boolean) => { calls.push([scope, enabled]); return enabled && start ? start() : true } : undefined,
      enterPictureInPictureAsync: async (scope: string) => { calls.push(["enter", scope]); return start ? start() : true },
      configurePictureInPictureAsync: async (...args: unknown[]) => { calls.push(["configure", ...args]); return true },
      isPictureInPictureSupportedAsync: async () => true,
      isPictureInPictureAsync: async () => active,
      addListener: (_name: string, handler: typeof event) => { event = handler; return { remove: () => calls.push(["remove"]) } },
    }) }
    throw new Error(name)
  } })
  return { exports, calls, timers, setStart: (value: () => Promise<boolean>) => { start = value }, setActive: (value: boolean) => { active = value }, emit: (scope: string, active: boolean, restore?: boolean, presentation?: string, starting?: boolean) => event({ scope, active, restore, presentation, starting }) }
}

test("iOS waits for the native start result and accepts the same scope's replacement surface", async () => {
  const h = harness("ios", true)
  const start = Promise.withResolvers<boolean>()
  h.setStart(() => start.promise)
  h.exports.registerIOSPictureInPicture("meeting", () => {})
  h.setActive(false)
  let settled = false
  const pending = h.exports.enterSystemPictureInPicture("meeting").then((started: boolean) => { settled = true; return started })
  await new Promise(resolve => setImmediate(resolve))
  const background = h.exports.systemPictureInPictureActive("meeting")
  const repeated = h.exports.enterSystemPictureInPicture("meeting")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(h.timers.length, 0, "a pending AVKit start must not time out at 800ms and shut down capture")
  h.exports.registerIOSPictureInPicture("meeting", () => {})
  start.resolve(true)
  assert.equal(await pending, true)
  assert.equal(await repeated, true)
  assert.equal(await background, true)
  assert.deepEqual(h.calls, [["meeting", true]])
})

test("iOS reports native rejection and discards success after an account replacement", async () => {
  for (const outcome of ["failed", "replaced"]) {
    const h = harness("ios", true)
    const start = Promise.withResolvers<boolean>()
    h.setStart(() => start.promise)
    h.exports.registerIOSPictureInPicture("meeting", () => {})
    const pending = h.exports.enterSystemPictureInPicture("meeting")
    await new Promise(resolve => setImmediate(resolve))
    if (outcome === "replaced") h.exports.registerIOSPictureInPicture("other", () => {})
    start.resolve(outcome !== "failed")
    assert.equal(await pending, false)
  }
})

test("Android awaits the native PiP transition, coalesces taps and keeps background capture until it finishes", async () => {
  const h = harness("android")
  const start = Promise.withResolvers<boolean>()
  h.setStart(() => start.promise)
  h.setActive(false)
  let finished = false
  const pending = h.exports.enterSystemPictureInPicture("meeting").then((value: boolean) => { finished = true; return value })
  const repeated = h.exports.enterSystemPictureInPicture("meeting")
  const background = h.exports.systemPictureInPictureActive("meeting")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  assert.deepEqual(h.calls, [["enter", "meeting"]])
  start.resolve(true)
  assert.equal(await pending, true)
  assert.equal(await repeated, true)
  assert.equal(await background, true)
  h.setStart(async () => { throw new Error("PiP unavailable") })
  assert.equal(await h.exports.enterSystemPictureInPicture("meeting"), false)
})

test("iOS background transition waits for AVKit but cannot retain a closed or replaced source", async () => {
  for (const outcome of ["started", "failed", "replaced"]) {
    const h = harness("ios")
    h.exports.registerIOSPictureInPicture("a", () => {})
    h.setActive(false)
    assert.equal(await h.exports.systemPictureInPictureActive("b"), false)
    const result = h.exports.systemPictureInPictureActive("a")
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.timers.length, 1)
    if (outcome === "replaced") h.exports.registerIOSPictureInPicture("b", () => {})
    h.setActive(outcome !== "failed")
    h.timers[0]()
    assert.equal(await result, outcome === "started")
  }
})

test("iOS Fabric sends start and stop to the scoped AVKit source, not a legacy view tag", async () => {
  const h = harness("ios", true)
  const legacy = () => assert.fail("legacy command")
  const stop = h.exports.registerIOSPictureInPicture("meeting", legacy, legacy)
  assert.equal(await h.exports.enterSystemPictureInPicture("meeting"), true)
  stop()
  assert.deepEqual(h.calls, [["meeting", true], ["meeting", false]])
})

test("delayed support check does not start a replacement account's PiP", async () => {
  const h = harness("ios")
  h.exports.registerIOSPictureInPicture("old", () => assert.fail("obsolete source"))
  const pending = h.exports.enterSystemPictureInPicture("old")
  h.exports.registerIOSPictureInPicture("new", () => assert.fail("wrong source"))
  assert.equal(await pending, false)
})

test("Android system PiP scopes events and forwards native entry and cleanup", async () => {
  const h = harness("android")
  const states: boolean[] = []
  const stop = h.exports.subscribeSystemPictureInPicture("account", (value: boolean) => states.push(value))
  h.emit("other", true)
  h.emit("account", true)
  h.emit("account", false)
  assert.deepEqual(states, [true, false])
  await h.exports.configureSystemPictureInPicture("account", true)
  assert.equal(await h.exports.enterSystemPictureInPicture("account"), true)
  await h.exports.configureSystemPictureInPicture("account", false)
  stop()
  assert.deepEqual(h.calls.map((call) => Array.from(call)), [["configure", "account", true, false], ["enter", "account"], ["configure", "account", false, false], ["remove"]])
})

test("iOS starts only the current account's registered native video surface", async () => {
  const h = harness("ios")
  let starts = 0
  const old = h.exports.registerIOSPictureInPicture("old", () => { starts += 10 })
  const stop = h.exports.registerIOSPictureInPicture("current", () => { starts++ })
  old()
  assert.equal(await h.exports.enterSystemPictureInPicture("old"), false)
  assert.equal(await h.exports.enterSystemPictureInPicture("current"), true)
  assert.equal(starts, 1)
  stop()
  assert.equal(await h.exports.enterSystemPictureInPicture("current"), false)
})

test("Expo prebuild declares PiP and preserves Activity configuration changes", () => {
  const require = createRequire(import.meta.url)
  const { configureMeetingPictureInPicture } = require("../plugins/with-meeting-picture-in-picture.js")
  const activity = { $: { "android:name": ".MainActivity", "android:configChanges": "keyboard|uiMode" } }
  const manifest = { manifest: { application: [{ activity: [activity] }] } }
  configureMeetingPictureInPicture(manifest)
  const once = JSON.stringify(manifest)
  configureMeetingPictureInPicture(manifest)
  assert.equal(JSON.stringify(manifest), once)
  assert.equal(activity.$["android:supportsPictureInPicture"], "true")
  for (const change of ["keyboard", "uiMode", "screenSize", "smallestScreenSize", "screenLayout", "orientation"]) assert.ok(activity.$["android:configChanges"].split("|").includes(change))
})

test("iOS config enables LiveKit background camera access with the required background mode", () => {
  const { expo } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  const [, options] = expo.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === "@livekit/react-native-expo-plugin");
  assert.equal(options.ios.enableMultitaskingCameraAccess, true);
  assert.ok(expo.ios.infoPlist.UIBackgroundModes.includes("voip"));
});

test("iOS closes the registered system window when ownership ends, without touching another account's source", async () => {
  const h = harness("ios")
  let stopped = 0
  const old = h.exports.registerIOSPictureInPicture("old", () => {}, () => { stopped += 100 })
  const current = h.exports.registerIOSPictureInPicture("current", () => {}, () => { stopped++ })
  old()
  await h.exports.configureSystemPictureInPicture("old", false)
  assert.equal(stopped, 0)
  await h.exports.configureSystemPictureInPicture("current", false)
  assert.equal(stopped, 1)
  current()
  assert.equal(stopped, 2)
  assert.equal(await h.exports.enterSystemPictureInPicture("current"), false)
})


test("iOS system PiP forwards explicit full-screen restoration separately from stopping", () => {
  const h = harness("ios")
  const transitions: [boolean, boolean | undefined][] = []
  const stop = h.exports.subscribeSystemPictureInPicture("account", (active: boolean, restore?: boolean) => transitions.push([active, restore]))
  h.emit("account", true)
  h.emit("other", false)
  h.emit("account", false, true)
  h.emit("account", false, false)
  assert.deepEqual(transitions, [[true, undefined], [false, true], [false, false]])
  stop()
})

test("Android audio PiP exposes compact and full-screen intents only to the active scope", async () => {
  const h = harness("android");
  const transitions: unknown[][] = [];
  h.exports.subscribeSystemPictureInPicture("account", (...args: unknown[]) => transitions.push(args));
  await h.exports.configureSystemPictureInPicture("account", true, true);
  h.emit("other", false, true, "compact");
  h.emit("account", false, true, "compact");
  h.emit("account", false, true, "fullScreen");
  assert.deepEqual(h.calls.map(call => Array.from(call)), [["configure", "account", true, true]]);
  assert.deepEqual(transitions, [[false, true, "compact", undefined], [false, true, "fullScreen", undefined]]);
});

test("iOS forwards AVKit's starting state without treating the animation as a completed start", async () => {
  const h = harness("ios", true);
  const native = Promise.withResolvers<boolean>();
  h.setStart(() => native.promise);
  h.exports.registerIOSPictureInPicture("account", () => {});
  const transitions: unknown[][] = [];
  h.exports.subscribeSystemPictureInPicture("account", (...args: unknown[]) => transitions.push(args));
  let settled = false;
  const pending = h.exports.enterSystemPictureInPicture("account").then((result: boolean) => { settled = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  h.emit("other", false, false, undefined, true);
  h.emit("account", false, false, undefined, true);
  assert.deepEqual(transitions, [[false, false, undefined, true]]);
  assert.equal(settled, false);
  native.resolve(true);
  assert.equal(await pending, true);
});
