import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const desktop = fileURLToPath(new URL("..", import.meta.url))
const electron = createRequire(import.meta.url)("electron")
const darwin = process.platform === "darwin"
const args = [desktop, "--snapkit-dev"]
function launch() {
  const app = path.resolve(electron, "../../..")
  if (process.argv.includes("--trace")) {
    if (!darwin) throw new Error("SnapKit 分段诊断仅支持 macOS")
    const script = path.resolve(desktop, "../../../snapkit/scripts/trace-macos.py")
    if (!existsSync(script))
      throw new Error("请先更新同级 snapkit 仓库，缺少 scripts/trace-macos.py")
    return spawn("python3", [script, app, ...args], { stdio: "inherit" })
  }
  // 由 macOS 启动已授权的 Electron.app，而不是继承终端的录屏权限归属。
  return darwin
    ? spawn("/usr/bin/open", ["-n", app, "--args", ...args], { stdio: "inherit" })
    : spawn(electron, args, { stdio: "inherit" })
}
const child = launch()
child.on("error", (error) => {
  console.error("SnapKit 联调启动失败：", error.message)
  process.exitCode = 1
})
child.on("exit", (code) => {
  process.exitCode = code ?? 1
})
