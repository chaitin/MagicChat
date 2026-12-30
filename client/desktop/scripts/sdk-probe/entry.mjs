import { existsSync, realpathSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// 本入口放在 resources/sdk，不能让 Node 继续向上查找其他副本。
const modules = fileURLToPath(new URL("./node_modules/", import.meta.url))
const sdk = join(modules, "@magicchat", "client-sdk")
const worker = join(sdk, "dist/hosts/desktop-worker.js")
const missing = (file) => {
  throw Object.assign(Error("SDK 发行物缺失或版本不匹配：" + file), { code: "incomplete_sdk" })
}
for (const [dir, name, version] of [
  [sdk, "@magicchat/client-sdk", "0.24.0"],
  [join(modules, "ws"), "ws", "8.21.3"],
]) {
  const file = join(dir, "package.json")
  if (!existsSync(file)) missing(name)
  const pkg = JSON.parse(readFileSync(file, "utf8"))
  if (pkg.name !== name || pkg.version !== version) missing(name)
}
for (const file of [
  worker,
  join(sdk, "dist/core.wasm"),
  join(sdk, "dist/hosts/desktop.d.ts"),
  join(sdk, "dist/typescript/index.d.ts"),
]) {
  if (!existsSync(file)) missing(file)
}
const ws = join(modules, "ws", "package.json")
if (realpathSync(createRequire(worker).resolve("ws/package.json")) !== realpathSync(ws))
  missing("ws")
const client = await import("@magicchat/client-sdk")
const desktop = await import("@magicchat/client-sdk/desktop")
export const { createClient } = client
export const {
  createAccountManager,
  createAuth,
  desktopHost,
  createDesktopPreferences,
  desktopResources,
} = desktop
