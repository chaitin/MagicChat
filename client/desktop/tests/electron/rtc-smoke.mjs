import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, mkdir, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { Worker } from "node:worker_threads"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import electron from "electron"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
// Invoke the pinned package's Node launcher directly. Windows cannot execute
// npm's .cmd shims through execFileSync, and CI must not use an ambient CLI.
const require = createRequire(import.meta.url)
const browserCLI = path.join(
  path.dirname(require.resolve("agent-browser/package.json")),
  "bin/agent-browser.js",
)
const browser = (args, options = {}) =>
  execFileSync(process.execPath, [browserCLI, ...args], options)
const temporary = await mkdtemp(path.join(os.tmpdir(), "magicchat-rtc-electron-"))
const session = browser(["session", "id", "--scope", "worktree", "--prefix", "rtc-electron"], {
  encoding: "utf8",
  cwd: root,
}).trim()
const token = randomUUID()
const controllerId = randomUUID()
const physicalMicrophone = process.env.RTC_ELECTRON_REAL_MICROPHONE === "true"
const callURL = process.env.RTC_ELECTRON_CALL_URL
let child
let api
let output = ""
let finished = false
let checksPassed = false
let cdpPort
let signalingServer
const run = (...args) =>
  browser(["--session", session, "--cdp", String(cdpPort), ...args], {
    encoding: "utf8",
    timeout: 30000,
  }).trim()
const pause = () => new Promise((resolve) => setTimeout(resolve, 50))
async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error(`Electron exited: ${output}`)
    await pause()
  }
  throw new Error(`Timed out: ${label}\n${output.slice(-3000)}`)
}
try {
  // Exercise Chromium's real CSP enforcement from file:// using the production
  // HTML policy. Business IPC tests and HTTP-hosted fixtures cannot cover this.
  // Browser commands use execFileSync, so the signaling endpoint must run off
  // this event loop to keep responding while Chromium executes the probe.
  signalingServer = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const { WebSocketServer } = require(workerData.ws);
    const server = require('node:http').createServer((_request, response) => {
      response.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end('validated');
    });
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', socket => socket.send('signal-connected'));
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `,
    { eval: true, workerData: { ws: require.resolve("ws") } },
  )
  const signalingPort = await new Promise((resolve, reject) => {
    signalingServer.once("message", resolve)
    signalingServer.once("error", reject)
  })
  const productionHTML = await readFile(path.join(root, "src/renderer/index.html"), "utf8")
  const policy = productionHTML.match(/content="([^"]*default-src[^"]*)"/)?.[1]
  assert.ok(policy, "production renderer CSP is required")
  const connections = policy
    .split(";")
    .find((directive) => directive.trim().startsWith("connect-src "))
  for (const protocol of ["http:", "https:", "ws:", "wss:"])
    assert.ok(connections?.split(/\s+/).includes(protocol), `${protocol} signaling must be allowed`)
  await writeFile(
    path.join(temporary, "csp.html"),
    productionHTML.replace(
      /<body>[\s\S]*<\/body>/,
      '<body><button id="probe">验证信令连接</button><output id="result"></output><script src="./csp.js"></script></body>',
    ),
  )
  await writeFile(
    path.join(temporary, "csp.js"),
    `
    document.querySelector('#probe').onclick = async () => {
      const result = document.querySelector('#result');
      try {
        const validation = await fetch('http://127.0.0.1:${signalingPort}/rtc/validate').then(r => r.text());
        const signal = await new Promise((resolve, reject) => {
          const socket = new WebSocket('ws://127.0.0.1:${signalingPort}/rtc');
          const timeout = setTimeout(() => { socket.close(); reject(new Error('signaling timeout')); }, 5000);
          socket.onmessage = event => { clearTimeout(timeout); socket.close(); resolve(event.data); };
          socket.onerror = () => { clearTimeout(timeout); socket.close(); reject(new Error('signaling blocked')); };
        });
        result.value = JSON.stringify({ validation, signal });
      } catch (error) { result.value = JSON.stringify({ error: String(error) }); }
      result.dataset.done = 'true';
    };
  `,
  )
  // Compile only the real production modules needed by this test. The emitted
  // preload stays self-contained, just as in the production Electron build.
  for (const filename of [
    "tests/electron/rtc-main.ts",
    "src/main/rtc-system.ts",
    "src/main/rtc-system-lifecycle.ts",
    "src/main/rtc-incoming-window.ts",
    "src/shared/rtc-system.ts",
    "src/preload/rtc-incoming.ts",
    "src/main/permission-policy.ts",
  ]) {
    const source = await readFile(path.join(root, filename), "utf8")
    const result = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    })
    const target = path.join(temporary, filename.replace(/\.ts$/, ".js"))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, result.outputText)
  }
  if (physicalMicrophone) {
    const { build } = await import("vite")
    await build({
      configFile: false,
      root,
      logLevel: "error",
      resolve: { dedupe: ["livekit-client"] },
      build: {
        outDir: temporary,
        emptyOutDir: false,
        lib: {
          entry: path.join(root, "tests/electron/rtc-microphone.ts"),
          name: "RTCRealMicrophone",
          formats: ["iife"],
          fileName: () => "microphone.js",
        },
      },
    })
    const html = [
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;self&apos;">',
      "<title>RTC microphone test</title>",
      '<button id="microphone-test">验证真实麦克风</button>',
      '<output id="microphone-result"></output><script src="./microphone.js"></script></html>',
    ].join("")
    await writeFile(path.join(temporary, "microphone.html"), html)
  }
  const reservation = createServer()
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve))
  const port = reservation.address().port
  cdpPort = port
  await new Promise((resolve) => reservation.close(resolve))
  const environment = {
    ...process.env,
    RTC_ELECTRON_TEST_DIR: temporary,
    RTC_ELECTRON_TEST_TOKEN: token,
    RTC_ELECTRON_TEST_CDP_PORT: String(port),
  }
  delete environment.ELECTRON_RUN_AS_NODE
  child = spawn(electron, [path.join(temporary, "tests/electron/rtc-main.js")], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout.on("data", (data) => {
    output += data
  })
  child.stderr.on("data", (data) => {
    output += data
  })
  child.on("error", (error) => {
    output += String(error)
  })
  await until(() => output.includes("RTC_FIXTURE "), "fixture start")
  const { port: apiPort } = JSON.parse(output.split("RTC_FIXTURE ")[1].split("\n")[0])
  api = async (route, body = {}) => {
    const response = await fetch(`http://127.0.0.1:${apiPort}${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data
  }
  let state = await api("/state")
  if (callURL) {
    assert.equal(state.microphonePermission, "granted", "physical microphone permission required")
    const { testElectronCall } = await import("./rtc-call-smoke.mjs")
    await testElectronCall({ run, api, port, session, callURL })
  } else {
    if (!physicalMicrophone) {
      const mainTargets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const cspTarget = mainTargets.find((target) => target.url.endsWith("/csp.html"))
      assert.ok(cspTarget, "CSP probe must load from a local file like the packaged app")
      run("tab", cspTarget.id)
      run("click", "#probe")
      run("wait", "#result[data-done=true]")
      assert.deepEqual(
        JSON.parse(run("eval", "JSON.parse(document.querySelector('#result').value)")),
        {
          validation: "validated",
          signal: "signal-connected",
        },
      )
      console.log(
        "PASS packaged renderer CSP permits HTTP validation and WebSocket signaling from file://",
      )
    }
    if (physicalMicrophone) {
      assert.equal(
        state.microphonePermission,
        "granted",
        "grant microphone access to the responsible macOS application before running physical capture",
      )
      const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then((response) =>
        response.json(),
      )
      const target = targets.find((value) => value.url.endsWith("/microphone.html"))
      assert.ok(target, "physical microphone test window must exist")
      run("tab", target.id)
      run("find", "role", "button", "click", "--name", "验证真实麦克风", "--exact")
      run(
        "wait",
        "--fn",
        "['passed','failed'].includes(document.querySelector('#microphone-result')?.dataset.state)",
      )
      const result = JSON.parse(
        run("eval", "JSON.parse(document.querySelector('#microphone-result').value)"),
      )
      assert.equal(result.error, undefined, JSON.stringify(result))
      assert.equal(result.preflightClosed, true)
      assert.equal(result.stopped, true)
      assert.ok(result.receivedPackets >= 20)
      console.log(
        "PASS physical microphone preflight, SDK mute/unmute, local RTP (" +
          result.receivedPackets +
          " packets), and capture shutdown",
      )
      assert.equal((await api("/untrusted-microphone")).microphoneDeniedOutsideMain, true)
      console.log("PASS non-main Electron window cannot acquire microphone")
    }
    assert.deepEqual(state.listeners, { ready: 0, action: 0 })
    const call = (name) => ({
      sessionId: randomUUID(),
      invitationId: randomUUID(),
      name,
      expiresAt: Date.now() + 30000,
    })
    const sync = (incoming, active = false, controller = controllerId) =>
      api("/sync", { targetId: "test-account", controllerId: controller, active, incoming })
    async function show(incoming) {
      await sync(incoming)
      await until(async () => (await api("/state")).incoming?.visible, "incoming window visible")
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
        response.json(),
      )
      const target = targets.find((value) => value.url.startsWith("data:text/html;charset=utf-8,"))
      assert.ok(target, "production incoming window CDP target must exist")
      run("tab", target.id)
      run("wait", "--text", incoming.name)
      state = await api("/state")
      assert.deepEqual(state.incoming, {
        visible: true,
        alwaysOnTop: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      })
      assert.deepEqual(state.listeners, { ready: 1, action: 1 })
      assert.equal(run("eval", "typeof window.require"), '"undefined"')
    }
    async function closed() {
      await until(async () => (await api("/state")).incoming === null, "incoming window closed")
      assert.deepEqual((await api("/state")).listeners, { ready: 0, action: 0 })
    }
    const specialName = "Caller <img src=x onerror=window.rtcInjected=true>"
    await show(call(specialName))
    assert.equal(
      run("eval", "Boolean(window.rtcInjected || document.querySelector('h1 img'))"),
      "false",
    )
    await api("/clear", { targetId: "test-account", controllerId })
    await closed()
    console.log("PASS caller names render as text in the sandboxed window")
    for (const [action, label] of [
      ["accept", "接听通话"],
      ["reject", "拒绝通话"],
      ["open", "查看详情"],
    ]) {
      const incoming = call(`RTC ${action}`)
      await show(incoming)
      const count = (await api("/state")).actions.length
      await api("/untrusted-action")
      assert.equal((await api("/state")).actions.length, count)
      run("find", "role", "button", "click", "--name", label, "--exact")
      await closed()
      state = await sync(incoming)
      assert.equal(state.incoming, null)
      assert.equal(state.actions.length, count + 1)
      assert.deepEqual(state.actions.at(-1), {
        targetId: "test-account",
        controllerId,
        sessionId: incoming.sessionId,
        invitationId: incoming.invitationId,
        action,
      })
      console.log(`PASS sandboxed native window ${action}, scoped IPC and listener cleanup`)
    }
    const old = call("Old controller")
    await show(old)
    const replacement = randomUUID()
    await sync(call("Replacement controller"), true, replacement)
    await api("/clear", { targetId: "test-account", controllerId })
    state = await api("/state")
    assert.ok(state.incoming)
    assert.equal(state.powerActive, true)
    assert.equal(state.throttling, false)
    await api("/clear", { targetId: "test-account", controllerId: replacement })
    await closed()
    state = await api("/state")
    assert.equal(state.powerActive, false)
    assert.equal(state.throttling, true)
    console.log("PASS controller replacement preserves the new window and power lease")

    await show(call("Account invalidation"))
    await sync(call("Account invalidation"), true)
    await api("/account", { target: "another-account" })
    await closed()
    state = await api("/state")
    assert.equal(state.powerActive, false)
    assert.equal(state.throttling, true)
    await api("/account", { target: "test-account" })
    console.log("PASS account invalidation closes the real window and releases power")

    const dismissed = call("Manual close")
    await show(dismissed)
    await api("/dismiss")
    await closed()
    assert.equal((await sync(dismissed)).incoming, null)
    console.log("PASS manually dismissed invitation does not reopen on sync")

    const expiring = { ...call("Deadline"), expiresAt: Date.now() + 1500 }
    await sync(expiring)
    await closed()
    console.log("PASS real timer closes expired incoming window")
    await sync(null, true)
    state = await api("/state")
    const starts = state.starts
    await sync(null, true)
    assert.equal((await api("/state")).starts, starts)
    await until(async () => !(await api("/state")).powerActive, "real heartbeat timeout", 25000)
    state = await api("/state")
    assert.equal(state.powerActive, false)
    assert.equal(state.throttling, true)
    assert.equal(state.starts, state.stops)
    console.log("PASS real heartbeat timeout releases the Electron power blocker")
    for (const operation of ["reload-main", "crash-main"]) {
      await show(call(`Renderer ${operation}`))
      await sync(call(`Renderer ${operation}`), true)
      await api(`/${operation}`)
      await closed()
      state = await api("/state")
      assert.equal(state.powerActive, false)
      assert.equal(state.throttling, true)
      console.log(`PASS main renderer ${operation} clears incoming UI and power lease`)
    }
    console.log(`INFO Electron ${state.electronVersion} on ${process.platform}/${process.arch}`)
    console.log(
      `INFO microphone permission=${state.microphonePermission}; no OS permission prompt was requested`,
    )
  }
  checksPassed = true
} finally {
  if (api && child?.exitCode === null) {
    try {
      await api("/stop")
    } catch {}
  }
  if (child && child.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ])
    if (child.exitCode === null) child.kill("SIGKILL")
    await new Promise((resolve) =>
      child.exitCode !== null ? resolve() : child.once("exit", resolve),
    )
  }
  finished = child?.exitCode === 0
  if (!checksPassed || !finished) {
    console.error(
      `Electron fixture failed (platform=${process.platform}/${process.arch}, exitCode=${child?.exitCode ?? "unknown"}, signal=${child?.signalCode ?? "none"})`,
    )
    if (output) console.error(output.slice(-16000))
  }
  try {
    browser(["--session", session, "close"], {
      stdio: "ignore",
      timeout: 5000,
    })
  } catch {}
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  await signalingServer?.terminate()
}
assert.ok(finished, "Electron fixture must exit cleanly")
