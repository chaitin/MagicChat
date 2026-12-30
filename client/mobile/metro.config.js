const path = require("node:path")
const { existsSync } = require("node:fs")
const sdk = require("../sdk/package.json")
const { getDefaultConfig } = require("expo/metro-config")

const config = getDefaultConfig(__dirname)
const sdkRoot = path.resolve(__dirname, "../sdk")
config.watchFolders = [
  ...(config.watchFolders ?? []),
  // app.json disables on-demand export so these external directories remain indexed.
  path.resolve(__dirname, "../shared"),
  path.resolve(__dirname, "../integrations/typescript"),
  path.resolve(__dirname, "../integrations/hosts"),
  path.resolve(__dirname, "../sdk/typescript"),
  path.resolve(__dirname, "../../assets/fonts/misans"),
  path.resolve(__dirname, "../../assets/fonts/noto-color-emoji"),
]

// 已准备的平台只消费随原生包同步的 JS；未准备时仅解析可独立使用的纯 TS 入口。
const bridge = path.resolve(__dirname, "modules/magicchat-sdk")
const prepared = existsSync(path.join(bridge, "debug-runtime.native.ts"))
const resolve = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  // The shared SDK uses NodeNext .js specifiers in TypeScript sources.
  // Native source consumers must resolve those specifiers before Metro adds platform suffixes.
  if (name.startsWith(".") && name.endsWith(".js") && context.originModulePath.startsWith(sdkRoot + path.sep)) {
    const source = path.resolve(path.dirname(context.originModulePath), name.slice(0, -3) + ".ts")
    if (existsSync(source)) return { type: "sourceFile", filePath: source }
  }
  if (name === sdk.name + "/messages" || name === sdk.name + "/preferences") {
    const target = sdk.exports["." + name.slice(sdk.name.length)].slice("./dist/".length)
    return {
      type: "sourceFile",
      filePath: prepared
        ? path.join(bridge, "runtime", target)
        : path.resolve(__dirname, "../sdk", target.replace(/[.]js$/, ".ts")),
    }
  }
  return (resolve ?? context.resolveRequest)(context, name, platform)
}

module.exports = config
