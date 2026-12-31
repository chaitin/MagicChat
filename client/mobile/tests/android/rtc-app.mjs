import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import https from "node:https"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const require = createRequire(import.meta.url)
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
const serial = process.env.ANDROID_SERIAL
assert.ok(sdk && serial?.startsWith("emulator-"), "set ANDROID_HOME and a disposable ANDROID_SERIAL emulator")
const nonce = process.env.RTC_MOBILE_TEST_NONCE
assert.match(nonce ?? "", /^[a-f0-9-]{36}$/, "set the fixture's RTC_MOBILE_TEST_NONCE")
const ready = JSON.parse(await readFile(process.env.LIVEKIT_MOBILE_FIXTURE_PATH, "utf8"))
const url = new URL(ready.url)
assert.equal(url.hostname, "127.0.0.1")
assert.equal(url.protocol, "https:")
const ca = await readFile(ready.certificate)
const port = url.port
const adb = path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
const run = (...args) => execFileSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 })
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'"
const shell = (...args) => run("shell", args.map(quote).join(" "))
assert.equal(shell("getprop", "ro.kernel.qemu").trim(), "1")
assert.equal(shell("getprop", "sys.boot_completed").trim(), "1")
const apiLevel = Number(shell("getprop", "ro.build.version.sdk").trim())
assert.ok(apiLevel >= 33)
const packageID = "cloud.baizhi.chat.sdkcandidate"
assert.equal(shell("pm", "list", "packages", packageID).trim(), "", "another run owns the native fixture APK")
const api = async (route, body) => {
  return new Promise((resolve, reject) => {
    const request = https.request(ready.url + "/__rtc-mobile" + route, {
      method: body === undefined ? "GET" : "POST", ca,
      headers: { Authorization: `Bearer ${nonce}`, "Content-Type": "application/json" }, timeout: 30000,
    }, response => {
      let data = ""
      response.on("data", chunk => { data += chunk })
      response.on("end", () => {
        try {
          assert.ok(response.statusCode >= 200 && response.statusCode < 300, "fixture request failed: " + route + " (" + response.statusCode + ")")
          resolve(response.statusCode === 204 ? null : JSON.parse(data))
        } catch (error) { reject(error) }
      })
    })
    request.on("error", reject)
    request.on("timeout", () => request.destroy(new Error("fixture request timed out")))
    request.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (await check()) return; await pause(300) }
  throw new Error("native application timed out: " + label)
}
const command = (operation, payload) => shell("am", "broadcast", "--include-stopped-packages", "-n", packageID + "/cloud.baizhi.chat.RTCAppTestReceiver",
  "--es", "nonce", nonce, "--es", "operation", operation, ...(payload ? ["--es", "payload", JSON.stringify(payload)] : []))
const uiPath = `/data/local/tmp/rtc-app-${nonce}.xml`
const ui = () => { shell("uiautomator", "dump", uiPath); return shell("cat", uiPath) }
function tapLabel(xml, label) {
  const nodes = xml.match(/<node\b[^>]+>/g) ?? []
  const node = nodes.find(value => value.includes(`text="${label}"`) || value.includes(`content-desc="${label}"`))
  assert.ok(node, "visible production UI action missing: " + label)
  const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  assert.ok(bounds)
  shell("input", "tap", String(Math.floor((Number(bounds[1]) + Number(bounds[3])) / 2)), String(Math.floor((Number(bounds[2]) + Number(bounds[4])) / 2)))
}
let installed = false
const reversedPorts = []
try {
  if (process.env.RTC_ANDROID_APP_BUILD !== "false") {
    execFileSync(process.execPath, [path.join(path.dirname(require.resolve("typescript/package.json")), "bin/tsc"),
      "--noEmit", "--project", "tests/android/tsconfig.json"], { cwd: root, stdio: "inherit", timeout: 60000 })
    const child = spawn(process.platform === "win32" ? "gradlew.bat" : "./gradlew", [
      "--init-script", "../tests/android/app-test.init.gradle", ":app:assembleRtcE2e",
      "-PreactNativeArchitectures=" + (process.env.RTC_ANDROID_TEST_ABI ?? "arm64-v8a"), "--max-workers=2", "--console=plain",
    ], { cwd: path.join(root, "android"), env: { ...process.env, EXPO_PUBLIC_RTC_E2E_URL: ready.url, EXPO_PUBLIC_RTC_E2E_NONCE: nonce, RTC_MOBILE_TEST_CERT: ready.certificate }, stdio: "inherit" })
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve) })
    assert.equal(code, 0, "native application build failed")
  }
  const mappings = run("reverse", "--list")
  const mediaPort = ready.media_url ? new URL(ready.media_url).port : ""
  const ports = [...new Set([port, mediaPort, ...(process.env.RTC_ANDROID_REVERSE_PORTS ?? "").split(",")].filter(Boolean))]
  for (const value of ports) {
    assert.match(value, /^\d{1,5}$/, "only explicit TCP ports can be reversed")
    assert.ok(Number(value) > 0 && Number(value) <= 65535)
    if (!mappings.includes(`tcp:${value} tcp:${value}`)) {
      assert.ok(!mappings.includes(`tcp:${value} `), "fixture reverse port is already owned")
      run("reverse", `tcp:${value}`, `tcp:${value}`); reversedPorts.push(value)
    }
  }
  run("install", "-t", path.join(root, "android/app/build/outputs/apk/rtcE2e/app-rtcE2e.apk"))
  installed = true
  for (const permission of ["POST_NOTIFICATIONS", "RECORD_AUDIO", "BLUETOOTH_CONNECT"]) shell("pm", "grant", packageID, "android.permission." + permission)
  assert.match(shell("dumpsys", "package", packageID), /android\.permission\.POST_NOTIFICATIONS: granted=true/)
  if (apiLevel >= 34) shell("appops", "set", packageID, "USE_FULL_SCREEN_INTENT", "ignore")
  shell("input", "keyevent", "224"); shell("wm", "dismiss-keyguard")
  shell("am", "start", "-W", "-n", packageID + "/cloud.baizhi.chat.MainActivity")
  await until(async () => (await api("/status")).events.some(e => e.event === "boot" && !e.restored), "first account preparation", 60000)
  await until(() => /消息|联系人|我的/.test(ui()), "production authenticated application shell", 60000)
  tapLabel(ui(), "办公")
  const office = ui()
  assert.ok(office.includes("打开文档") && office.includes("打开会议"), "documents and meetings share the office entry")
  tapLabel(office, "打开会议")
  await until(() => ui().includes("发起会议"), "meeting home opens without creating a call", 30000)
  console.log("PASS Android office navigation: documents and meetings, meeting home")
  const originalPID = shell("pidof", packageID).trim()
  shell("am", "force-stop", packageID)
  const incoming = await api("/incoming", {})
  const { session_id: _session, ...payload } = incoming
  // The emulator's wall clock can lag the host by a fraction of a second.
  // Preserve the server deadline and wait for a valid remaining native TTL.
  await until(() => Number(payload.call_expires_at) <= Number(shell("date", "+%s").trim()) * 1000 + 29000,
    "payload remaining TTL fits the native 30-second contract", 15000)
  assert.ok(command("incoming", payload).includes("incoming-dispatched"), "native receiver authenticated the current build nonce")
  await until(() => command("probe").includes("incoming=true"), "production incoming notification")
  assert.notEqual(shell("pidof", packageID).trim(), originalPID, "native receiver runs after actual process death")
  assert.equal((await api("/status")).events.filter(e => e.event === "boot").length, 1, "notification alone must not boot React UI or answer")
  command("answer")
  await until(async () => (await api("/status")).events.some(e => e.event === "boot" && e.restored), "cold login restoration")
  await until(async () => (await api("/status")).events.some(e => e.event === "audio" && e.packets >= 20), "real native SDK audio RTP received", 45000)
  const connectedUI = ui()
  assert.ok(connectedUI.includes("已连接"), "production call modal is connected")
  assert.ok(connectedUI.includes("开启麦克风"), "microphone stays off until explicit UI action")
  assert.equal((await api("/status")).receivedPackets, 0, "the callee publishes no microphone before explicit consent")
  await until(() => command("probe").includes("ongoing=true"), "production foreground call service")
  tapLabel(connectedUI, "开启麦克风")
  await until(async () => (await api("/status")).receivedPackets >= 20, "native microphone RTP reaches real caller", 20000)
  const status = await api("/status")
  const inbound = Math.max(...status.events.filter(event => event.event === "audio").map(event => event.packets))
  tapLabel(ui(), "挂断")
  await until(async () => {
    const state = await api("/status")
    return state.activeLeases === 0 && state.unconfirmedRooms === 0
  }, "business lease and SFU cleanup", 20000)
  await until(() => command("probe").includes("incoming=false,ongoing=false"), "native call notifications released")
  console.log(`PASS full native application: persisted login, process death, notification answer, authenticated route, production UI, bidirectional SDK RTP (native received ${inbound}, caller received ${status.receivedPackets}) and hangup cleanup`)
} catch (error) {
  // This fixture exposes only lifecycle states and packet counters, so a failed
  // run leaves enough evidence to distinguish identity, transport and UI faults.
  try { console.error("Native fixture outcomes: " + JSON.stringify(await api("/status"))) } catch {}
  try { console.error("Native bridge probe: " + command("probe")) } catch {}
  throw error
} finally {
  if (installed) { try { shell("am", "force-stop", packageID) } catch {}; run("uninstall", packageID) }
  for (const value of reversedPorts) { try { run("reverse", "--remove", `tcp:${value}`) } catch {} }
  try { shell("rm", "-f", uiPath) } catch {}
  try { await api("/stop", {}) } catch {}
}
