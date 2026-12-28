import { readFileSync } from "node:fs"
import path from "node:path"

// 主线程只打包纯正文和首屏偏好。账号宿主、Worker 和 WASM 仍按版本独立发布。
const root = path.resolve(__dirname, "../sdk")
const manifest = JSON.parse(
  readFileSync(path.join(root, "package.json"), "utf8")
)
export const sdkEntries = Object.fromEntries(
  ["messages", "web/preferences"].map((name) => [
    manifest.name + "/" + name,
    path.resolve(root, manifest.exports["./" + name]),
  ])
)
