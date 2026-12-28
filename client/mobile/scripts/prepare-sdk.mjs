import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"

const root = fileURLToPath(new URL("../modules/magicchat-sdk/", import.meta.url))
const sdk = fileURLToPath(new URL("../../sdk/", import.meta.url))
const config = join(root, "expo-module.config.json")
const platform = process.argv[2]
if (!["android", "ios", "both", "off"].includes(platform)) throw Error("请选择 android、ios、both 或 off")
if (platform !== "off") {
  for (const part of ["state.js", "projection.js"]) {
    if (!existsSync(join(sdk, "dist/typescript/common", part)))
      throw Error("缺少配套的客户端状态和标准字段，请先重新构建 client/sdk 和原生运行包")
  }
}
rmSync(config, { force: true })
const debugEntry = join(root, "debug-runtime.native.ts")
rmSync(debugEntry, { force: true })
if (platform === "off") process.exit(0)
const { version } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"))
const packages = join(sdk, "dist/mobile/packages")
const platforms = []
if (platform !== "ios") {
  const dir = join(root, "android/sdk")
  mkdirSync(dir, { recursive: true })
  execFileSync(
    "jar",
    [
      "xf",
      join(packages, "android", "magicchat-sdk-" + version + ".aar"),
      "classes.jar",
      "jni",
      "proguard.txt",
    ],
    { cwd: dir },
  )
  platforms.push("android")
}
if (platform !== "android") {
  for (const part of ["MagicChatCore.xcframework", "Sources/MagicChatSDK"]) {
    cpSync(join(packages, "ios", part), join(root, "ios/sdk", part), { recursive: true })
  }
  platforms.push("apple")
}
for (const part of ["hosts", "typescript"]) {
  cpSync(join(sdk, "dist", part), join(root, "runtime", part), { recursive: true })
}
writeFileSync(
  debugEntry,
  `import { createAccountManager, createAuth } from './runtime/hosts/mobile.js'
import { getSDKBridge } from './index'
import type { MobileManager } from './contracts'

export function openDebugManager(): MobileManager | null {
  const bridge = getSDKBridge()
  if (!bridge) return null
  const manager = createAccountManager({ bridge })
  return { ...manager, createAuth, canOpenOffline: bridge.canOpenOffline }
}
`,
)
writeFileSync(
  config,
  JSON.stringify(
    {
      platforms,
      android: { modules: ["cloud.baizhi.sdk.MagicChatSDKModule"] },
      apple: { modules: ["MagicChatSDKModule"] },
    },
    null,
    2,
  ),
)
