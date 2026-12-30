import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build, Platform } from "electron-builder"
import { parse } from "yaml"

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const sdk = resolve(here, "../../../sdk")
const electronDist = join(dirname(require.resolve("electron/package.json")), "dist")
const probeName = "jiying-sdk-d0"

// 只使用 npm 实际会发布的内容，不能把源码树或开发机的 node_modules 当作运行时依赖。
export function stageSDK(root) {
  const resources = join(root, "sdk")
  const modules = join(resources, "node_modules")
  const client = join(modules, "@magicchat", "client-sdk")
  mkdirSync(client, { recursive: true })
  const args = ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", root]
  const windows = process.platform === "win32"
  if (windows) args.unshift(join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"))
  const [pack] = JSON.parse(
    execFileSync(windows ? process.execPath : "npm", args, { cwd: sdk, encoding: "utf8" }),
  )
  if (pack.name !== "@magicchat/client-sdk" || pack.version !== "0.24.0") {
    throw Error("需要 @magicchat/client-sdk 0.24.0 的本地发行物")
  }
  execFileSync("tar", ["xf", join(root, pack.filename), "-C", client, "--strip-components=1"])
  const ws = dirname(require.resolve("ws/package.json"))
  if (require("ws/package.json").version !== "8.21.3") throw Error("ws 版本与 Desktop 锁文件不一致")
  cpSync(ws, join(modules, "ws"), { recursive: true })
  cpSync(join(here, "entry.mjs"), join(resources, "entry.mjs"))
  return { resources, version: pack.version }
}

export function prepare(root) {
  const name = probeName
  const { resources, version } = stageSDK(root)
  const app = join(root, "app")
  mkdirSync(app)
  cpSync(join(here, "main.mjs"), join(app, "main.mjs"))
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({
      name,
      version,
      productName: name,
      type: "module",
      main: "main.mjs",
      description: "即应桌面 SDK 隔离验证",
      author: "即应",
    }),
  )
  return { app, resources }
}

// 与正式发布配置完全隔离。只生成本机目录包，不签名、不发布、不打安装程序。
export async function packageProbe(root, { app, resources, candidate = false, primary = false }) {
  const name = candidate ? "jiying-sdk-validation" : probeName
  const appId = candidate ? "chat.jiying.desktop.sdkvalidation" : "chat.jiying.desktop.sdkprobe"
  let out
  await build({
    projectDir: app,
    targets: Platform.current().createTarget("dir"),
    publish: "never",
    config: {
      appId,
      executableName: name,
      electronVersion: require("electron/package.json").version,
      electronDist,
      directories: { output: join(root, "build") },
      asar: true,
      files: candidate
        ? ["out/**/*", "resources/*.png", "verify-only.json", "package.json"]
        : ["main.mjs", "package.json"],
      // builder 会在目录遍历中过滤 node_modules，必须按发行包根显式复制。
      extraResources: primary
        ? parse(readFileSync(resolve("electron-builder.yml"), "utf8")).extraResources.map(
            ({ from, to }) => ({ from: resolve(from), to }),
          )
        : ["entry.mjs", "node_modules/@magicchat/client-sdk", "node_modules/ws"].map((file) => ({
            from: join(resources, file),
            to: "sdk/" + file,
          })),
      npmRebuild: false,
      mac: { identity: null },
      win: { signAndEditExecutable: false },
      afterPack({ appOutDir }) {
        out = appOutDir
      },
    },
  })
  if (!out) throw Error("未生成 Electron 目录包")
  const mac = process.platform === "darwin"
  const base = mac ? join(out, name + ".app", "Contents") : out
  const executable = mac
    ? join(base, "MacOS", name)
    : join(base, name + (process.platform === "win32" ? ".exe" : ""))
  const dir = join(base, mac ? "Resources" : "resources")
  if (!readFileSync(join(dir, "app.asar")).length) throw Error("缺少主进程 ASAR")
  return { executable, resources: join(dir, "sdk") }
}
