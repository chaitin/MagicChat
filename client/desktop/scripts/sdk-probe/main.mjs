import { app, safeStorage } from "electron"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

// 唯一入口是验证脚本；拒绝使用 Electron 的默认用户目录。
const { D0_ROOT: root, D0_PHASE: phase } = process.env
if (!root || !existsSync(join(root, ".probe"))) app.exit(2)
const profile = join(root, phase === "locked" ? "contender" : "profile")
const directory = join(root, "account")
mkdirSync(profile, { recursive: true })
app.setPath("userData", profile)
app.setPath("sessionData", profile)
app.disableHardwareAcceleration()

async function fixture() {
  const user = { id: randomUUID(), email: "sdk@example.test", name: "验证账号" }
  const expires = (seconds) => new Date(Date.now() + seconds * 1000).toISOString()
  const session = {
    token: randomUUID(),
    refresh_token: randomUUID(),
    expires_at: expires(3600),
    refresh_expires_at: expires(86400),
    refresh_absolute_expires_at: expires(172800),
  }
  const server = createServer((req, res) => {
    req.resume()
    const path = req.url.split("?")[0]
    const data =
      path === "/api/client/auth/login"
        ? { user, mobile_session: session }
        : path === "/api/client/me"
          ? { user }
          : path === "/api/client/v2/sync/state"
            ? { conversations: [], has_more: false }
            : null
    res.writeHead(data ? 200 : 404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ success: !!data, data }))
  })
  server.on("upgrade", (_, socket) => socket.destroy())
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const target = {
    serverId: "probe",
    serverUrl: "http://127.0.0.1:" + server.address().port,
    userId: user.id,
  }
  return {
    target,
    user,
    session,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

async function offline(sdk, target) {
  return sdk.createClient({
    ...target,
    online: false,
    host: sdk.desktopHost({ directory, session: { token: randomUUID() } }),
  })
}

async function checkStorage(sdk) {
  const denied = join(root, "denied")
  const backends = [{ isEncryptionAvailable: () => false }]
  if (process.platform === "linux")
    backends.push({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "basic_text",
    })
  for (const storage of backends) {
    const manager = sdk.createAccountManager({ directory: denied, safeStorage: storage })
    await assert.rejects(
      manager.login({
        serverId: "probe",
        serverUrl: "http://127.0.0.1",
        email: "sdk@example.test",
        password: randomUUID(),
      }),
      { code: "secure_storage_unavailable" },
    )
    await manager.close()
    assert.equal(existsSync(denied), false)
  }
}

async function write(sdk, manager) {
  const local = await fixture()
  try {
    const { client, account } = await manager.login({
      ...local.target,
      email: local.user.email,
      password: randomUUID(),
    })
    await client.setOnline(false)
    const sessions = await manager.list()
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].key, account.key)
    assert.ok(!("session" in sessions[0]))
    const ciphertext = readFileSync(join(directory, "sessions", account.key + ".session"))
    assert.ok(
      !ciphertext.includes(local.session.token) &&
        !ciphertext.includes(local.session.refresh_token),
    )
    await assert.rejects(offline(sdk, local.target), { message: "account_busy" })
    // 独立进程绕开 JS 进程内的互斥表，检查真实 SQLite 账号写锁。
    await promisify(execFile)(process.execPath, ["--user-data-dir=" + join(root, "contender")], {
      env: { ...process.env, D0_PHASE: "locked", D0_TARGET: JSON.stringify(local.target) },
      timeout: 30000,
    })
    assert.ok(existsSync(join(root, "locked.ok")))
    const editor = await client.drafts.open(process.env.D0_ROOM, { delayMs: 60000 })
    editor.update({ text: "进程退出前的草稿" })
    // 不调用 flush 或 editor.close，让账号管理器的关闭屏障负责最终持久化。
  } finally {
    local.close()
  }
}

async function run() {
  assert.equal(process.type, "browser")
  assert.equal(app.isPackaged, phase !== "dev")
  if (app.isPackaged) assert.ok(app.getAppPath().endsWith("app.asar"))
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "..")
  const entry = pathToFileURL(join(resources, "sdk", "entry.mjs")).href
  if (phase === "missing") {
    await assert.rejects(import(entry), { code: "incomplete_sdk" })
    return
  }
  const sdk = await import(entry)
  if (phase === "locked") {
    await assert.rejects(offline(sdk, JSON.parse(process.env.D0_TARGET)), {
      message: "account_busy",
    })
    return
  }
  if (phase === "dev") {
    await checkStorage(sdk)
    const client = await offline(sdk, {
      serverId: "dev",
      serverUrl: "http://127.0.0.1",
      userId: randomUUID(),
    })
    try {
      await client.start()
      assert.equal(await client.drafts.get(process.env.D0_ROOM), null)
    } finally {
      await client.close()
    }
    return
  }
  const manager = sdk.createAccountManager({ directory, safeStorage })
  try {
    if (phase === "write") await write(sdk, manager)
    else {
      assert.equal(phase, "reopen")
      const saved = await manager.list()
      assert.equal(saved.length, 1)
      const { client } = await manager.restore(saved[0].key, { online: false })
      assert.equal((await client.drafts.get(process.env.D0_ROOM))?.text, "进程退出前的草稿")
      assert.equal((await client.messages.pending()).length, 0)
    }
  } finally {
    await manager.close()
  }
}

app
  .whenReady()
  .then(run)
  .then(() => {
    writeFileSync(
      join(root, phase + ".ok"),
      JSON.stringify({
        electron: process.versions.electron,
        backend:
          process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : process.platform,
      }),
      { flag: "wx" },
    )
    app.exit(0)
  })
  .catch((error) => {
    console.error(
      "桌面 SDK 验证失败",
      phase,
      error.code ?? error.name,
      error.stack
        ?.split("\n")
        .filter((line) => line.trim().startsWith("at "))
        .slice(0, 4)
        .join("\n"),
    )
    app.exit(1)
  })
