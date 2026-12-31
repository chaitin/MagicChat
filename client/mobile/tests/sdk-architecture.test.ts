import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join, posix } from "node:path"
import test from "node:test"
import ts from "typescript"

const root = join(import.meta.dirname, "..")
const bridge = "modules/magicchat-sdk/"
const retiredUI = /^@?tamagui(?:\/|$)/
const routeOwners = new Set([
  "src/app/_layout.tsx",
  "src/app/(app)/_layout.tsx",
  "src/app/(app)/(drawer)/(tabs)/_layout.tsx",
  "src/app/index.tsx",
  "src/app/login.tsx",
  "src/app/account-management.tsx",
])

function violation(file: string, specifier: string) {
  if (retiredUI.test(specifier)) return "移动端界面应复用 XGUI 和 React Native 组件"
  const target = specifier.startsWith(".")
    ? posix.join(posix.dirname(file), specifier)
    : posix.normalize(specifier.replace(/^@\//, "src/"))
  if (file.startsWith(bridge) && target.startsWith("src/")) return "原生桥反向依赖应用"
  if (target.startsWith("src/features/sdk-debug/") || target.endsWith("/debug-types"))
    return "已退役的调试业务入口"
  if (file.startsWith("src/") && !file.startsWith("src/adapters/sdk/")) {
    if (
      target.startsWith(bridge) ||
      target.startsWith("../sdk/") ||
      target.startsWith("@magicchat/client-sdk")
    )
      return "绕过 SDK 适配层"
  }
  if (/^src\/(domain|application|adapters)\//.test(file) && target.startsWith("src/features/"))
    return "基础模块反向依赖页面"
  if (
    file.startsWith("src/domain/") &&
    /^(react(?:-native)?(?:\/|$)|src\/(adapters|providers|application)\/)/.test(target)
  )
    return "领域规则依赖运行环境"
  if (/^src\/(features|components|xgui)\//.test(file) && target.startsWith("src/config/sdk-mode"))
    return "展示层判断应用版本"
  const sharedView = /^src\/features\/.*-(?:form|view)\.tsx$/.test(file)
  if (sharedView && /^src\/providers\/(?:auth|client-data|push|realtime)-provider/.test(target))
    return "共用视图不能挂载旧版运行时"
  const sessionFeature =
    /\/(?:use-)?sdk-[^/]+\.tsx?$/.test(file) ||
    /^src\/(?:features\/(?:contacts\/directory|conversation\/(?:history|attachments))|navigation\/.*-routes)/.test(
      file,
    )
  if (
    (sharedView || sessionFeature) &&
    /^src\/features\/.*-screen(?:\.tsx?)?$/.test(target) &&
    !/\/(?:sdk-[^/]+|directory)-screen(?:\.tsx?)?$/.test(target)
  )
    return "应直接依赖共用视图，不应从旧版业务页面导入"
  if (file.endsWith("/conversation-timeline.tsx") && /\/(?:use-[^/]+|sdk\/contracts)$/.test(target))
    return "时间线不能依赖业务 Hook 或 SDK 实例"
  if (
    file.startsWith("src/app/") &&
    !routeOwners.has(file) &&
    target.startsWith("src/providers/sdk-workspace")
  )
    return "业务路由应使用统一分流入口"
  if (
    target === "src/adapters/sdk/runtime" &&
    ![
      "src/application/session/use-account-owner.ts",
      "src/application/session/use-session-lifecycle.ts",
      "src/diagnostics/sdk-panel.tsx",
    ].includes(file)
  )
    return "普通页面不能直接打开运行时"
}

function problems(path: string, source: string) {
  return ts.preProcessFile(source, true, true).importedFiles.flatMap(({ fileName }) => {
    const reason = violation(path, fileName)
    return reason ? [path + " → " + fileName + "：" + reason] : []
  })
}

test("移动端依赖清单不再引入旧组件库", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const packages = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
  assert.deepEqual(packages.filter((name) => retiredUI.test(name)), [])
})

test("业务、领域、会话和原生桥遵守单向依赖", () => {
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" }).map(
    (file) => "src/" + file,
  )
  files.push(...readdirSync(join(root, bridge)).map((file) => bridge + file))
  const failures = files
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) => problems(file.replaceAll("\\", "/"), readFileSync(join(root, file), "utf8")))
  assert.deepEqual(failures, [])
})

test("越界检查能拦下相对路径、别名、类型导入和动态加载", () => {
  for (const [file, code] of [
    ["src/domain/chat.ts", 'import type { View } from "react-native"'],
    ["src/features/chat.tsx", 'import "@/config/sdk-mode"'],
    ["src/features/me/sdk-settings.tsx", 'import { SettingsView } from "./me-screen"'],
    ["src/features/me/profile-view.tsx", 'import { useAuth } from "@/providers/auth-provider"'],
    [
      "src/features/conversation/history/conversation-timeline.tsx",
      'import type { useSDKHistory } from "./use-history"',
    ],
    ["src/features/chat.tsx", 'import type { Client } from "../../modules/magicchat-sdk/contracts"'],
    ["src/adapters/sdk/model.ts", 'export { Widget } from "../../features/widget"'],
    ["src/app/chat.tsx", 'require("@/providers/sdk-workspace")'],
    [bridge + "bridge.ts", 'import("../../src/realtime/asr-realtime-client")'],
  ])
    assert.equal(problems(file, code).length, 1, code)
})

// Follow repository-local re-exports, including shared modules and import types.
function transitiveSDKLeaks(entries: string[], source: (file: string) => string | undefined) {
  const failures: string[] = []
  const references = (code: string) => {
    const names = new Set(ts.preProcessFile(code, true, true).importedFiles.map((v) => v.fileName))
    const ast = ts.createSourceFile("module.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    function visit(node: ts.Node) {
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
        names.add(node.argument.literal.text)
      ts.forEachChild(node, visit)
    }
    visit(ast)
    return [...names]
  }
  for (const entry of entries) {
    const visited = new Set<string>()
    function walk(file: string, chain: string[]) {
      if (file.startsWith("src/adapters/sdk/") || visited.has(file)) return
      visited.add(file)
      const code = source(file)
      if (code === undefined) return
      for (const ref of references(code)) {
        const target = ref.startsWith("@/") ? "src/" + ref.slice(2)
          : ref.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), ref)) : ref
        const path = [...chain, target]
        if (/^(?:\.\.\/(?:sdk|integrations)\/|@magicchat\/|modules\/(?:magicchat-sdk|integrations)\/)/.test(target)) {
          failures.push(path.join(" → "))
          continue
        }
        if (!ref.startsWith(".") && !ref.startsWith("@/")) continue
        const resolved = [target, target + ".ts", target + ".tsx", target + "/index.ts"]
          .find((candidate) => source(candidate) !== undefined)
        if (resolved) walk(resolved, [...chain, resolved])
      }
    }
    walk(entry, [entry])
  }
  return failures
}

test("shared 转导出和类型引用必须经过移动 SDK 适配层", () => {
  const cache = new Map<string, string | undefined>()
  const source = (file: string) => {
    if (!cache.has(file)) {
      try { cache.set(file, readFileSync(join(root, file), "utf8")) }
      catch { cache.set(file, undefined) }
    }
    return cache.get(file)
  }
  const entries = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file)).map((file) => "src/" + file)
  assert.deepEqual(transitiveSDKLeaks(entries, source), [])
})

test("传递边界检查拦下 shared 导出及 import 类型，允许适配层", () => {
  for (const code of [
    'export * from "../sdk/typescript/ui-message.ts"',
    'export type Body = import("../sdk/typescript/ui-message.ts").UIMessage',
  ]) {
    const sources: Record<string, string> = {
      "src/core/model.ts": 'export * from "../../../shared/contract"',
      "../shared/contract.ts": code,
    }
    assert.equal(transitiveSDKLeaks(["src/core/model.ts"], (file) => sources[file]).length, 1)
    sources["src/core/model.ts"] = 'export * from "@/adapters/sdk/contract"'
    sources["src/adapters/sdk/contract.ts"] = code
    assert.deepEqual(transitiveSDKLeaks(["src/core/model.ts"], (file) => sources[file]), [])
  }
})
