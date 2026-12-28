import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import { resolveServerAssetUrl } from "@/lib/server-asset-url"
import * as strategy from "@/components/avatar/avatar-strategy"
import { xguiColors } from "@/xgui/theme/colors"

function load(file: string, modules: Record<string, unknown>) {
  const src = readFileSync(new URL("../src/components/avatar/" + file, import.meta.url), "utf8")
  const script = ts.transpileModule(src, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  const api: Record<string, Function> = {}
  runInNewContext(script, {
    exports: api,
    URL,
    AbortController,
    require: (id: string) => modules[id] ?? assert.fail(id),
  })
  return api
}

test("移动端协作封面只读公开 HTTPS 地址，按账号隔离缓存，失败只绕过缓存重试一次", () => {
  let attempt = 0
  const modules: Record<string, unknown> = {
    react: {
      useState: () => [
        attempt,
        (value: number) => {
          attempt = value
        },
      ],
    },
    "react/jsx-runtime": { jsx: (_: unknown, props: unknown) => props },
    "react-native": { StyleSheet: { absoluteFill: {} } },
    "expo-image": { Image: "Image" },
    "@/lib/server-asset-url": { resolveServerAssetUrl },
  }
  const api = load("avatar-layers.tsx", modules)
  const render = (avatar: string, id = "account-a") =>
    api.ProjectCover({
      server: { id, url: "https://example.test/chat" },
      avatar,
      render: (image: unknown) => image ?? "默认图标",
    })
  for (const unsafe of [
    "",
    "http://example.test/cover",
    "file:///private",
    "https://user:pass@example.test/a",
  ]) {
    assert.equal(render(unsafe), "默认图标")
  }
  const cover = render("cover.svg?v=2#fragment")
  assert.equal(cover.source.uri, "https://example.test/chat/cover.svg?v=2")
  assert.equal(cover.source.headers, undefined)
  assert.notEqual(cover.source.cacheKey, render("cover.svg?v=2", "account-b").source.cacheKey)
  cover.onError()
  const retry = render("cover.svg?v=2")
  assert.equal(retry.cachePolicy, "none")
  retry.onError()
  assert.equal(render("cover.svg?v=2"), "默认图标")
})

for (const mimeType of ["image/webp", "image/gif", "image/svg+xml"]) {
  test("两端头像使用 SDK 本地文件、保留透明底色且不自动播放：" + mimeType, async () => {
    for (const os of ["android", "ios"]) {
      const colors = os === "android" ? xguiColors.dark : xguiColors.light
      const jsx = (type: unknown, props: unknown) => ({ type, props })
      const slots: unknown[] = []
      let cursor = 0,
        mounted = false,
        reads = 0
      // 实际 Provider 在同一客户端内复用加载器，换实例时才更换函数。
      const loadAvatar = async () => {
        reads++
        return { uri: "file:///cache/local-id", mimeType }
      }
      let current = loadAvatar
      const modules: Record<string, unknown> = {
        react: {
          createContext: () => ({}),
          useContext: (context: unknown) => context === avatarSource.AvatarSource ? current : null,
          useEffect: (effect: () => void) => {
            if (!mounted) effect()
          },
          useState(value: unknown) {
            const i = cursor++
            if (!(i in slots)) slots[i] = value
            return [
              slots[i],
              (next: unknown) => {
                slots[i] = next
              },
            ]
          },
        },
        "react/jsx-runtime": { jsx, jsxs: jsx },
        "react-native": {
          View: "View",
          Image: "Image",
          Platform: { OS: os },
          StyleSheet: { absoluteFill: {} },
        },
        "expo-image": { Image: "Thumbnail" },
        "@/xgui": { useXGUITheme: () => ({ colors }) },
        "@/components/icons/app-icon": { AppIcon: "AppIcon" },
        "@/components/avatar/avatar-strategy": strategy,
        "@/diagnostics/mobile-perf": { MOBILE_PERF_ENABLED: false },
        "@/diagnostics/mobile-memory": { trackResource() {} },
        "./avatar-layers": {},
      }
      for (const name of ["Briefcase01Icon", "Robot01Icon", "UserIcon", "UserMultipleIcon"]) {
        modules["@hugeicons/core-free-icons/dist/esm/" + name] = { __esModule: true, default: name }
      }
      const avatarSource = load("avatar-source.tsx", modules)
      modules["./avatar-source"] = avatarSource
      const { AppAvatar } = load("app-avatar.tsx", modules)
      const group = mimeType === "image/webp"
      const props = {
        type: group ? "group" : "user",
        entityId: "entity",
        server: { id: "a", url: "https://example.test" },
      }
      const fallback = group ? "UserMultipleIcon" : "UserIcon"
      function draw(avatar: string) {
        cursor = 0
        const node = AppAvatar({ ...props, avatar })
        return typeof node.type === "function" ? node.type(node.props) : node
      }
      const empty = draw("")
      assert.equal(empty.props.children.type, "AppIcon")
      assert.equal(empty.props.children.props.icon, fallback)
      assert.equal(empty.props.style.backgroundColor, group ? colors.yellow : colors.indigo)
      assert.equal(reads, 0)
      assert.equal(draw("avatar.png").props.children.props.icon, fallback)
      mounted = true
      await Promise.resolve()
      const ready = draw("avatar.png")
      assert.equal(reads, 1)
      const child = ready.props.children
      assert.equal(child.type, os === "android" || mimeType !== "image/webp" ? "Thumbnail" : "Image")
      assert.equal(child.props.source.uri, "file:///cache/local-id")
      if (mimeType === "image/gif") assert.equal(child.props.autoplay, false)
      assert.equal(ready.props.style.backgroundColor, "#CDF3DF")
      current = async () => ({ uri: "file:///cache/other", mimeType })
      assert.equal(draw("avatar.png").props.children.props.icon, fallback, "新实例首帧不能显示旧图")
      current = loadAvatar
      ready.props.children.props.onError()
      assert.equal(draw("avatar.png").props.children.props.icon, fallback)
    }
  })
}
