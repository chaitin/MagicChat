import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { readFile, writeFile, mkdir, mkdtemp } from "node:fs/promises"
import https from "node:https"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const device = process.env.RTC_IOS_TEST_DEVICE
assert.match(device ?? "", /^[A-F0-9-]{36}$/i, "select a disposable iOS simulator")
const run = (...args) => execFileSync("xcrun", args, { encoding: "utf8", timeout: 60000, maxBuffer: 8 << 20 })
const devices = Object.values(JSON.parse(run("simctl", "list", "devices", "--json")).devices).flat()
assert.ok(devices.some(d => d.udid === device && d.state === "Booted" && /test/i.test(d.name)), "a booted test simulator is required")
const app = process.env.RTC_IOS_TEST_APP
assert.ok(app?.endsWith(".app"), "build the simulator app using tests/ios/build-app.mjs")
const nonce = process.env.RTC_MOBILE_TEST_NONCE
assert.match(nonce ?? "", /^[a-f0-9-]{36}$/i)
const ready = JSON.parse(await readFile(process.env.LIVEKIT_MOBILE_FIXTURE_PATH, "utf8"))
assert.equal(new URL(ready.url).hostname, "127.0.0.1")
assert.equal(new URL(ready.url).protocol, "https:")
const ca = await readFile(ready.certificate)
const directory = await mkdtemp(path.join(tmpdir(), "magicchat-rtc-ios-run-"))
const bundle = "cloud.baizhi.chat"
const helperID = "cloud.baizhi.rtc.sim-call-ui"
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const api = (route, body) => new Promise((resolve, reject) => {
  const req = https.request(ready.url + "/__rtc-mobile" + route, { method: body ? "POST" : "GET", ca,
    headers: { Authorization: `Bearer ${nonce}`, "Content-Type": "application/json" }, timeout: 30000 }, res => {
    let raw = ""; res.on("data", chunk => raw += chunk)
    res.on("end", () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`fixture ${route} status ${res.statusCode}`))
      try { resolve(res.statusCode === 204 ? null : JSON.parse(raw)) } catch (e) { reject(e) }
    })
  }); req.on("error", reject); req.on("timeout", () => req.destroy(new Error("fixture timeout")))
  req.end(body ? JSON.stringify(body) : undefined)
})
async function until(check, label, timeout = 60000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return; await pause(300) }
  throw new Error("iOS application timed out: " + label)
}
async function flow(name, steps, whenReady) {
  const file = path.join(directory, name + ".yaml")
  await writeFile(file, `appId: ${bundle}\n---\n${steps}\n`)
  const child = spawn(process.env.MAESTRO_BIN ?? "maestro", ["--device", device, "test", "--test-output-dir", directory, file])
  let output = "", triggered = false, triggerError
  const timeout = setTimeout(() => { triggerError = new Error(`UI driver timeout: ${name}`); child.kill("SIGKILL") }, 90000)
  const completed = new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve) })
  child.stdout.on("data", chunk => {
    output += chunk; process.stdout.write(chunk)
    if (whenReady && !triggered && output.includes("Tap on (Optional)")) {
      triggered = true; void whenReady().catch(error => { triggerError = error; child.kill() })
    }
  })
  child.stderr.on("data", chunk => process.stderr.write(chunk))
  const code = await completed
  clearTimeout(timeout)
  assert.equal(code, 0, triggerError?.message ?? `iOS UI flow failed: ${name}`)
  if (whenReady) assert.ok(triggered, "the UI driver must trigger the incoming request")
}
let installed = false, helper = false
try {
  const apps = run("simctl", "listapps", device)
  if (!apps.includes('"com.apple.facetime"')) {
    const helperApp = path.join(directory, "SimulatorCallUI.app")
    await mkdir(helperApp)
    await writeFile(path.join(helperApp, "Info.plist"), `<?xml version="1.0"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${helperID}</string><key>CFBundleExecutable</key><string>SimulatorCallUI</string>
<key>CFBundleName</key><string>SimulatorCallUI</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string>
<key>MinimumOSVersion</key><string>16.4</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>SimulatorCallUI</string>
<key>CFBundleURLSchemes</key><array><string>facetime</string></array></dict></array></dict></plist>`)
    run("--sdk", "iphonesimulator", "swiftc", "-sdk", run("--sdk", "iphonesimulator", "--show-sdk-path").trim(),
      "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-ios16.4-simulator`, "-parse-as-library",
      path.join(root, "tests/ios/SimulatorCallUI.swift"), "-o", path.join(helperApp, "SimulatorCallUI"))
    execFileSync("codesign", ["--force", "--sign", "-", helperApp])
    run("simctl", "install", device, helperApp); helper = true
    console.log("INFO simulator has no FaceTime executable; using test-only URL UI host with the production CXProvider bridge")
  }
  run("simctl", "keychain", device, "add-root-cert", ready.certificate)
  try { run("simctl", "terminate", device, bundle) } catch {}
  run("simctl", "install", device, app); installed = true
  run("simctl", "privacy", device, "grant", "microphone", bundle)
  run("simctl", "launch", device, bundle)
  await until(async () => (await api("/status")).events.some(e => e.event === "boot"), "production account startup")
  await flow("prepare", '- tapOn:\n    text: "允许"\n    optional: true\n- extendedWaitUntil:\n    visible: ".*消息.*"\n    timeout: 30000')
  await flow("navigation", '- tapOn: "办公"\n- extendedWaitUntil:\n    visible: "打开文档"\n    timeout: 20000\n- assertVisible: "打开会议"\n- tapOn: "打开会议"\n- extendedWaitUntil:\n    visible: "发起会议"\n    timeout: 20000\n- takeScreenshot: ios-office-meetings')
  console.log("PASS iOS office navigation: documents and meetings, meeting home")
  run("simctl", "terminate", device, bundle)
  run("simctl", "launch", device, bundle)
  await until(async () => (await api("/status")).events.some(e => e.event === "boot" && e.restored), "persisted account restoration")
  await flow("answer", '- tapOn:\n    text: "打开"\n    optional: true\n- launchApp:\n    stopApp: false\n- extendedWaitUntil:\n    visible:\n      text: "接听"\n    timeout: 10000\n- tapOn:\n    text: "接听"\n- extendedWaitUntil:\n    visible: ".*已连接.*"\n    timeout: 20000\n- takeScreenshot: ios-connected', async () => {
    await api("/incoming", {})
    // callservicesd opens the simulator's URL host. Return to the real app
    // outside XCTest, which cannot query its old app while another is active.
    if (helper) for (let i = 0; i < 4; i++) {
      await pause(1000)
      run("simctl", "launch", device, bundle)
    }
  })
  await until(async () => (await api("/status")).events.some(e => e.event === "audio" && e.packets >= 20), "native audio RTP reception")
  assert.equal((await api("/status")).receivedPackets, 0, "no microphone publication before explicit consent")
  await flow("microphone", '- tapOn: "开启麦克风"\n- takeScreenshot: ios-microphone-active')
  await until(async () => (await api("/status")).receivedPackets >= 20, "microphone RTP reaches caller")
  const media = await api("/status")
  await flow("hangup", '- tapOn: "挂断"\n- tapOn: "关闭"\n- extendedWaitUntil:\n    visible: ".*消息.*"\n    timeout: 15000\n- takeScreenshot: ios-clean')
  await until(async () => { const x = await api("/status"); return x.activeLeases === 0 && x.unconfirmedRooms === 0 }, "lease and SFU cleanup")
  console.log(`PASS iOS production app: persisted account, incoming UI, native bidirectional RTP (received ${Math.max(...media.events.filter(e => e.event === "audio").map(e => e.packets))}, caller received ${media.receivedPackets}), consent and hangup cleanup`)
  console.log("UI artifacts: " + directory)
} finally {
  if (installed) { try { run("simctl", "terminate", device, bundle) } catch {}; run("simctl", "uninstall", device, bundle) }
  if (helper) run("simctl", "uninstall", device, helperID)
  try { await api("/stop", {}) } catch {}
}
