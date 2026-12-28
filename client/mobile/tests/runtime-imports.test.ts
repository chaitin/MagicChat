import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { posix } from "node:path"
import test from "node:test"
import ts from "typescript"

const root = new URL("../src/", import.meta.url)
const files = new Set(
  readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]sx?$/.test(f)),
)
const entries = [...files].filter((f) => f.startsWith("app/"))
const imports = new Map<string, string[]>()

// 去掉类型再找引用，保留 re-export、require 和动态导入，避免只检查路由第一层。
function dependencies(file: string) {
  const previous = imports.get(file)
  if (previous) return previous
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, root), "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const names = ts.preProcessFile(outputText, true, true).importedFiles.map((item) => item.fileName)
  imports.set(file, names)
  return names
}

function fromRoutes(platform: "android" | "ios") {
  const suffixes = ["." + platform, ".native", ""]
  const extensions = [".js", ".jsx", ".ts", ".tsx"].flatMap((ext) => suffixes.map((s) => s + ext))
  const paths = new Map(entries.map((file) => [file, [file]]))
  for (const [file, path] of paths) {
    for (const ref of dependencies(file)) {
      if (!ref.startsWith("@/") && !ref.startsWith(".")) continue
      const base = ref.startsWith("@/") ? ref.slice(2) : posix.join(posix.dirname(file), ref)
      if (base.startsWith("../") || /\.(png|jpe?g|webp|ttf|otf|json)$/.test(base)) continue
      const resolved = [base, base + "/index"]
        .flatMap((b) => [b, ...extensions.map((ext) => b + ext)])
        .find((p) => files.has(p))
      assert.ok(resolved, platform + " 内部导入未解析：" + file + " → " + ref)
      if (!paths.has(resolved)) paths.set(resolved, [...path, resolved])
    }
  }
  return paths
}

test("项目页面和数据层不直接依赖 IM SDK、请求通道或原生引擎", () => {
  for (const file of files) {
    if (!/^(?:features|data)\/projects\//.test(file) && file !== "app/(app)/office/projects.tsx") continue
    const source = readFileSync(new URL(file, root), "utf8")
    assert.doesNotMatch(source, /@magicchat\/client-sdk|adapters\/sdk|modules\/magicchat-sdk|\.request\s*[<(]/, file)
  }
})

for (const platform of ["android", "ios"] as const)
  test(platform + " 路由不得带入旧业务，必须包含重置、SDK 和共用媒体", () => {
    const paths = fromRoutes(platform)
    const forbidden = [
      /^(navigation\/legacy-screens|providers\/legacy-runtime\.tsx|providers\/(auth|client-data|realtime|push|push-coordinator)-provider)/,
      /^(notifications\/|realtime\/realtime-client|data\/(auth\/(?!security-boundaries)|database\/|contacts\/|conversations\/|api-client|protected-api-client|query\/index))/,
      /^data\/(messages\/(index|message-(manager|cache|repository)|messages-api)|projects\/project-(manager|cache-store)|resources\/(index|resource-(cache-store|repository|hooks|read-url-api)))/,
    ]
    const leaks = [...paths].filter(([file]) => forbidden.some((re) => re.test(file)))
    assert.equal(
      leaks.length,
      0,
      leaks
        .slice(0, 6)
        .map(([, path]) => path.join(" → "))
        .join("\n"),
    )
    for (const file of [
      "providers/sdk-workspace.tsx",
      "features/bootstrap/sdk-reset-gate.tsx",
      "adapters/sdk/product.native.ts",
      "adapters/sdk/runtime.ts",
      "features/auth/sdk-login-form.tsx",
      "components/avatar/avatar-layers.tsx",
      "data/messages/message-normalizer.ts",
      "data/messages/message-image.ts",
      "data/projects/project-normalizer.ts",
      "features/conversation/voice/use-voice-message-recorder.ts",
    ])
      assert.ok(paths.has(file), file)
    assert.ok(!paths.has("realtime/asr-realtime-client.ts"))
  })
