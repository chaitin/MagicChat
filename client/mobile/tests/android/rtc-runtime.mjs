import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
assert.ok(sdk, "set ANDROID_HOME to the Android SDK")
const adb = path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
const serial = process.env.ANDROID_SERIAL
assert.ok(serial?.startsWith("emulator-"), "set ANDROID_SERIAL to a disposable booted emulator")
const run = (...args) => execFileSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout: 15000 })
assert.equal(run("shell", "getprop", "ro.kernel.qemu").trim(), "1")
assert.equal(run("shell", "getprop", "sys.boot_completed").trim(), "1", "wait for emulator boot to complete")
assert.ok(Number(run("shell", "getprop", "ro.build.version.sdk").trim()) >= 33, "Android API 33+ is required")
const oldLockDisabled = run("shell", "locksettings", "get-disabled").trim()
const nonce = randomUUID()
const number = "15551234567"
const seen = new Set()
let commandError
const log = spawn(adb, ["-s", serial, "logcat", "-T", "1", "-v", "raw", "RTCRuntimeTest:I", "*:S"], { stdio: ["ignore", "pipe", "pipe"] })
let buffered = ""
log.stdout.on("data", chunk => {
  buffered += chunk
  const lines = buffered.split("\n")
  buffered = lines.pop()
  for (const line of lines) {
    if (!line.startsWith(nonce + ":")) continue
    const stage = line.slice(nonce.length + 1).trim()
    if (seen.has(stage)) continue
    seen.add(stage)
    process.stdout.write("INFO emulator phone stage " + stage + "\n")
    try {
      const action = { RING: "call", ACCEPT: "accept", CANCEL: "cancel" }[stage]
      if (action) assert.match(run("emu", "gsm", action, number), /^OK\s*$/, "emulator GSM command failed")
    } catch (error) { commandError = error }
  }
})
try {
  run("shell", "input", "keyevent", "224")
  run("shell", "wm", "dismiss-keyguard")
  const child = spawn(process.platform === "win32" ? "gradlew.bat" : "./gradlew", [
    ":magicchat-rtc-system:connectedDebugAndroidTest",
    "-PreactNativeArchitectures=" + (process.env.RTC_ANDROID_TEST_ABI ?? "arm64-v8a"),
    process.env.RTC_ANDROID_TEST_CLASS
      ? "-Pandroid.testInstrumentationRunnerArguments.class=" + process.env.RTC_ANDROID_TEST_CLASS
      : "-Pandroid.testInstrumentationRunnerArguments.package=cloud.baizhi.rtc",
    "-Pandroid.testInstrumentationRunnerArguments.rtcRuntimeNonce=" + nonce,
    "--console=plain",
  ], { cwd: path.join(root, "android"), env: process.env, stdio: "inherit" })
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", resolve)
  })
  if (commandError) throw commandError
  assert.equal(code, 0, "Android native runtime regression failed")
  for (const stage of ["RING", "ACCEPT", "CANCEL"]) assert.ok(seen.has(stage), "missing actual emulator phone stage " + stage)
} finally {
  log.kill("SIGTERM")
  try { run("emu", "gsm", "cancel", number) } catch {}
  for (const command of [
    ["cmd", "deviceidle", "unforce"], ["dumpsys", "battery", "reset"],
    ["input", "keyevent", "224"], ["wm", "dismiss-keyguard"],
  ]) { try { run("shell", ...command) } catch {} }
  if (["true", "false"].includes(oldLockDisabled)) {
    try { run("shell", "locksettings", "set-disabled", oldLockDisabled) } catch {}
  }
}
