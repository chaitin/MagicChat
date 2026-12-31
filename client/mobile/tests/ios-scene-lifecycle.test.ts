import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import test from "node:test"
import { nativeProjectFixture } from "./native-project-fixture.ts"
const require = createRequire(import.meta.url)
const { addSceneLifecycle } = require("../plugins/with-ios-scenes.js")

test("Expo prebuild generates a scene-owned window with Expo lifecycle forwarding", async () => {
  const root = await nativeProjectFixture()
  const delegate = await readFile(new URL("ios/app/AppDelegate.swift", root), "utf8")
  const plist = await readFile(new URL("ios/app/Info.plist", root), "utf8")
  assert.match(plist, /UIApplicationSceneManifest/)
  assert.match(plist, /MagicChatSceneDelegate/)
  assert.match(delegate, /UIWindow\(windowScene: windowScene\)/)
  assert.doesNotMatch(delegate, /UIWindow\(frame: UIScreen.main.bounds\)/)
  for (const event of ["applicationDidBecomeActive", "applicationWillResignActive", "applicationWillEnterForeground", "applicationDidEnterBackground"]) {
    assert.ok(delegate.includes('appDelegate?.' + event))
  }
  assert.match(delegate, /connectionOptions.notificationResponse/)
  assert.match(delegate, /connectionOptions.userActivities/)
  assert.match(delegate, /connectionOptions.urlContexts/)
  assert.equal(addSceneLifecycle(delegate), delegate)
  assert.throws(() => addSceneLifecycle("unexpected template"), /Cannot locate/)
})
