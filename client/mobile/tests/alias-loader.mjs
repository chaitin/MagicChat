import { pathToFileURL } from "node:url"
import { resolve as resolvePath, extname } from "node:path"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"

const sdkSource = pathToFileURL(resolvePath("../sdk/typescript")).href + "/"
const {
  compilerOptions: { paths },
} = JSON.parse(readFileSync(new URL("../tsconfig.json", import.meta.url), "utf8"))

export async function load(url, context, nextLoad) {
  if (url.startsWith(sdkSource) && url.endsWith(".ts")) {
    // SDKError 使用构造参数属性，单纯删除类型标注无法执行。
    const { default: ts } = await import("typescript")
    const { outputText } = ts.transpileModule(await readFile(new URL(url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    return { format: "module", shortCircuit: true, source: outputText }
  }
  return nextLoad(url, context)
}

export function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@magicchat/client-sdk/") && paths[specifier]) {
    return nextResolve(pathToFileURL(resolvePath(paths[specifier][0])).href, context)
  }
  // 源码测试直接使用 SDK 的草稿会话；NodeNext 的相对 .js 引用对应仓库内的 .ts 文件。
  if (context.parentURL?.startsWith(sdkSource) && specifier.startsWith(".") && specifier.endsWith(".js")) {
    const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL)
    if (existsSync(source)) return nextResolve(source.href, context)
  }
  if (specifier.startsWith("@/")) {
    return {
      shortCircuit: true,
      url: pathToFileURL(resolvePath(process.cwd(), "src", `${specifier.slice(2)}.ts`)).href,
    }
  }
  if (
    specifier.startsWith(".") &&
    context.parentURL?.startsWith("file:") &&
    !extname(specifier)
  ) {
    const url = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(url)) return nextResolve(url.href, context);
  }
  if (
    specifier.startsWith(".") &&
    specifier.endsWith(".js") &&
    (context.parentURL?.includes("/sdk/") || context.parentURL?.includes("/integrations/"))
  ) {
    const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
    if (existsSync(source)) return nextResolve(source.href, context);
  }
  return nextResolve(specifier, context);
}
