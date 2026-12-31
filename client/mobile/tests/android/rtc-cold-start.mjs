import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
assert.ok(sdk, "set ANDROID_HOME to the Android SDK")
const serial = process.env.ANDROID_SERIAL
assert.ok(serial?.startsWith("emulator-"), "set ANDROID_SERIAL to a disposable emulator")
const adb = path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
const run = (...args) => execFileSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout: 30000 })
assert.equal(run("shell", "getprop", "ro.kernel.qemu").trim(), "1")
assert.equal(run("shell", "getprop", "sys.boot_completed").trim(), "1")
const apiLevel = Number(run("shell", "getprop", "ro.build.version.sdk").trim())
assert.ok(apiLevel >= 33)
const packageID = "cloud.baizhi.rtc.test"
assert.equal(run("shell", "pm", "list", "packages", packageID).trim(), "", "another test owns the RTC fixture APK; finish that test first")
const nonce = randomUUID()
const lockDisabled = run("shell", "locksettings", "get-disabled").trim()
let installed = false
try {
  const child = spawn(process.platform === "win32" ? "gradlew.bat" : "./gradlew", [
    ":magicchat-rtc-system:assembleDebugAndroidTest",
    "-PreactNativeArchitectures=" + (process.env.RTC_ANDROID_TEST_ABI ?? "arm64-v8a"), "--console=plain",
  ], { cwd: path.join(root, "android"), env: process.env, stdio: "inherit" })
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve) })
  assert.equal(code, 0, "native fixture build failed")
  run("install", "-t", path.join(root, "modules/rtc-system/android/build/outputs/apk/androidTest/debug/magicchat-rtc-system-debug-androidTest.apk"))
  installed = true
  run("shell", "input", "keyevent", "224")
  run("shell", "wm", "dismiss-keyguard")
  if (apiLevel >= 34) run("shell", "appops", "set", packageID, "USE_FULL_SCREEN_INTENT", "ignore")
  for (const phase of ["persistSystemAnswer", "restoreSystemAnswerInNewProcess"]) {
    if (phase === "restoreSystemAnswerInNewProcess") run("shell", "am", "force-stop", packageID)
    const output = run("shell", "am", "instrument", "-w", "-r", "-e", "class",
      "cloud.baizhi.rtccold.RTCColdStartTest#" + phase, "-e", "rtcColdNonce", nonce,
      packageID + "/androidx.test.runner.AndroidJUnitRunner")
    process.stdout.write(output)
    assert.match(output, /OK \(1 test\)/, "cold-start phase failed: " + phase)
    assert.match(output, /INSTRUMENTATION_CODE: -1/, "instrumentation did not finish normally")
  }
  console.log("PASS actual Android process death preserves the system answer, opaque route and original deadline")
} finally {
  if (installed) {
    try { run("shell", "am", "force-stop", packageID) } catch {}
    run("uninstall", packageID)
  }
  if (["true", "false"].includes(lockDisabled)) {
    try { run("shell", "locksettings", "set-disabled", lockDisabled) } catch {}
  }
}
