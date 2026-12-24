import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import { resolveServerAssetUrl } from "@/lib/server-asset-url"

test("移动端协作封面只读公开 HTTPS 地址，按账号隔离缓存，失败只绕过缓存重试一次", () => {
  const file = "avatar-layers.tsx"
  const src = readFileSync(new URL("../src/components/avatar/" + file, import.meta.url), "utf8")
  const script = ts.transpileModule(src, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  let failed: string | undefined
  const modules: Record<string, unknown> = {
    "react": { useState: () => [failed, (key: string) => { failed = key }] },
    "react/jsx-runtime": { jsx: (_: unknown, props: unknown) => props },
    "react-native": { StyleSheet: { absoluteFill: {} } },
    "expo-image": { Image: "Image" },
    "@/lib/server-asset-url": { resolveServerAssetUrl },
  }
  const api: Record<string, Function> = {}
  runInNewContext(script, { exports: api, URL, require: (id: string) => modules[id] ?? assert.fail(id) })
  const render = (avatar: string, id = "account-a") =>
    api.ProjectCover({ server: { id, url: "https://example.test/chat" }, avatar })
  for (const unsafe of ["", "http://example.test/cover", "file:///private", "https://user:pass@example.test/a"]) {
    assert.equal(render(unsafe), null)
  }
  const cover = render("cover.svg?v=2#fragment")
  assert.equal(cover.source.uri, "https://example.test/chat/cover.svg?v=2")
  assert.equal(cover.source.headers, undefined)
  assert.notEqual(cover.source.cacheKey, render("cover.svg?v=2", "account-b").source.cacheKey)
  cover.onError()
  const retry = render("cover.svg?v=2")
  assert.equal(retry.cachePolicy, "none")
  assert.equal(retry.onError, undefined)
  assert.equal(render("cover.svg?v=3").cachePolicy, "memory-disk")
})
