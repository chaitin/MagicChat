import { execFileSync } from "node:child_process"
import { runIsolated } from "./isolated.mjs"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import electron from "electron"
import { packageProbe, prepare } from "./stage.mjs"

function launch(root) {
  const { D0_APP: app, D0_EXE: exe, D0_RESOURCES: resources } = process.env
  function check(phase, label) {
    const args = ["--user-data-dir=" + join(root, "profile")]
    if (process.platform === "linux") args.push("--password-store=gnome-libsecret")
    if (phase === "dev") args.push(app)
    execFileSync(phase === "dev" ? electron : exe, args, {
      cwd: root,
      env: { ...process.env, D0_PHASE: phase },
      stdio: "inherit",
      timeout: 60000,
    })
    const result = JSON.parse(readFileSync(join(root, phase + ".ok"), "utf8"))
    console.log("通过：" + label + "（Electron " + result.electron + "，" + result.backend + "）")
  }
  check("dev", "开发入口、离线 Worker、拒绝不安全存储")
  check("write", "打包主进程、加密账号、同进程和跨进程账号锁、退出保存")
  check("reopen", "新进程离线解密、重新取得账号锁、恢复草稿")
  // 只操作临时目录包；资源不完整时不能从父目录或开发环境补齐。
  renameSync(join(resources, "node_modules/ws"), join(resources, "ws-removed"))
  check("missing", "缺少 ws 时拒绝启动 SDK")
}

async function verify() {
  const root = mkdtempSync(join(tmpdir(), "即应 SDK D0-"))
  try {
    writeFileSync(join(root, ".probe"), "D0")
    const input = prepare(root)
    const output = await packageProbe(root, input)
    const env = {
      ...process.env,
      D0_ROOT: root,
      D0_APP: input.app,
      D0_EXE: output.executable,
      D0_RESOURCES: output.resources,
      D0_ROOM: randomUUID(),
    }
    runIsolated(root, env, [process.execPath, import.meta.filename, "--launch"])
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (process.argv[2] === "--launch") launch(process.env.D0_ROOT)
else await verify()
