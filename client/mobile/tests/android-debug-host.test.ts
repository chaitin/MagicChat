import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import test from "node:test"
import { nativeProjectFixture } from "./native-project-fixture.ts"
const require = createRequire(import.meta.url)
const { useApplicationDebugMode } = require("../plugins/with-android-debug-host.js")

test("Expo prebuild selects the application's debug mode instead of React Native library mode", async () => {
  const root = await nativeProjectFixture()
  const source = await readFile(new URL("android/app/src/main/java/cloud/baizhi/chat/MainApplication.kt", root), "utf8")
  assert.match(source, /useDevSupport = BuildConfig.DEBUG/)
  assert.equal(useApplicationDebugMode(source), source)
  assert.throws(() => useApplicationDebugMode("unknown template"), /Cannot locate/)
})
