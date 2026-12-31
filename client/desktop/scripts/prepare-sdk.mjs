import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  readFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { stageSDK } from "./sdk-probe/stage.mjs"

// dev、build 和各平台打包共用经发行包导出检查的宿主。不要在应用启动时探测或回退到仓库依赖。
const parent = resolve("test-results/sdk-runtime")
mkdirSync(parent, { recursive: true })
const scratch = mkdtempSync(join(parent, "prepare-"))
try {
  if (
    !existsSync(resolve("../sdk/dist/core.wasm")) ||
    !existsSync(resolve("../sdk/dist/hosts/desktop-worker.js"))
  )
    throw Error("请先在 client/sdk 执行 npm run build 生成 SDK 发行物")
  const { resources } = stageSDK(scratch)
  const entry = await import(pathToFileURL(join(resources, "entry.mjs")).href)
  const host = join(resources, "node_modules/@magicchat/client-sdk/dist/hosts/desktop")
  const types = readFileSync(join(host, "accounts.d.ts"), "utf8")
  if (
    !entry.createAccountManager ||
    !entry.desktopResources?.openStream ||
    !entry.desktopResources?.exportTo ||
    !existsSync(join(host, "../../typescript/common/state.js")) ||
    !existsSync(join(host, "../../typescript/common/projection.js")) ||
    !existsSync(join(host, "../common/heartbeat.js")) ||
    !existsSync(join(host, "application.js")) ||
    !readFileSync(join(host, "../auth/types.d.ts"), "utf8").includes("desktopBrowser?") ||
    !types.includes("requireEmptyQueue") ||
    !types.includes("requestApplicationJSON")
  )
    throw Error("当前 SDK 缺少桌面宿主能力，请重新构建 client/sdk")
  const destination = join(parent, "sdk")
  const previous = join(scratch, "previous")
  if (existsSync(destination)) renameSync(destination, previous)
  try {
    renameSync(resources, destination)
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, destination)
    throw error
  }
  cpSync(resolve("../integrations/dist"), join(parent, "integrations"), { recursive: true })
  console.log("Desktop 已准备 SDK 0.24.0、Worker、WASM 和 ws")
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
