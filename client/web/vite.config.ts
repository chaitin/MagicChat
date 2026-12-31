import path from "path"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { sdkEntries } from "./sdk-entries"

const clientApiProxyTarget =
  process.env.TARGET?.trim() || "http://localhost:20080"
const documentCollaborationProxyTarget =
  process.env.DOCUMENT_SERVER_TARGET?.trim() || "http://localhost:20100"
const documentCollaborationProxyOrigin = new URL(
  documentCollaborationProxyTarget
).origin
const clientBuildCommit =
  process.env.VITE_CLIENT_BUILD_COMMIT?.trim() || "development"

export function createClientVersionManifest(commit: string) {
  return `${JSON.stringify({ commit })}\n`
}

function clientVersionManifestPlugin(commit: string): Plugin {
  return {
    name: "client-version-manifest",
    generateBundle() {
      this.emitFile({
        fileName: "version.json",
        source: createClientVersionManifest(commit),
        type: "asset",
      })
    },
  }
}

// 原样发布模块树，避免打包器改写 Worker、SQLite 及内核的相对地址。
function sdkAssets(): Plugin {
  const files = new Map<string, Buffer>()
  return {
    name: "client-sdk-assets",
    config(_, { mode }) {
      const root = path.resolve(__dirname, "../sdk/dist")
      if (mode === "test" && process.env.VITEST) return
      if (!existsSync(root)) {
        throw new Error("缺少客户端 SDK，请先在 client/sdk 执行 npm run build")
      }
      const { version } = JSON.parse(
        readFileSync(path.join(root, "../package.json"), "utf8")
      )
      const base = "/sdk/" + version + "/"
      for (const entry of readdirSync(root, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile()) continue
        const file = path.join(entry.parentPath, entry.name)
        const name = path.relative(root, file).split(path.sep).join("/")
        if (
          name === "core.wasm" ||
          /^(?:typescript|hosts\/(?:auth|common|web|sqlite))\/.*\.(?:m?js|wasm)$/.test(
            name
          ) ||
          ["hosts/web.js", "hosts/runtime.js", "hosts/web-worker.js"].includes(
            name
          )
        )
          files.set(base + name, readFileSync(file))
      }
      for (const name of [
        "core.wasm",
        "hosts/web.js",
        "hosts/web/client.js",
        "hosts/common/heartbeat.js",
        "hosts/web/speech.js",
        "typescript/common/state.js",
        "typescript/common/projection.js",
        "typescript/messages/model.js",
        "typescript/resources/handle.js",
        "hosts/web/drafts.js",
        "typescript/portable/speech.js",
        "typescript/portable/message-body.js",
        "typescript/drafts.js",
        "typescript/draft-session.js",
        "typescript/stickers.js",
        "hosts/web-worker.js",
        "hosts/sqlite/index.mjs",
        "typescript/index.js",
      ]) {
        if (!files.has(base + name))
          throw Error(
            "缺少 SDK 资源，请先在 client/sdk 运行 npm run build：" + name
          )
      }
      // 旧版同样有 stickers.image，但会忽略 variant，打开面板就下载所有可见原图。
      const stickerModule = files.get(base + "typescript/stickers.js")
      const wasm = files.get(base + "core.wasm")
      if (
        !wasm?.includes("previousFollowing") ||
        !wasm.includes("messages.sendWithDraft") ||
        !files
          .get(base + "typescript/attachments.js")
          ?.includes("attachments.preview") ||
        !files
          .get(base + "typescript/draft-session.js")
          ?.includes("pendingReview") ||
        !files
          .get(base + "typescript/drafts.js")
          ?.includes("drafts.saveVersion")
      ) {
        throw Error(
          "SDK 缺少原子草稿或待发预览能力，请重新构建 SDK 0.21 及对应 WASM"
        )
      }
      if (
        !stickerModule?.includes("variant:") ||
        !files.get(base + "hosts/runtime.js")?.includes("stickerVariants") ||
        !wasm?.includes("stickerVariants") ||
        !wasm.includes("originalFallback")
      ) {
        throw Error(
          "SDK 缺少表情缩略图支持，请在 client/sdk 重新构建并同步更新 JS、Worker 和 WASM"
        )
      }
      if (
        !files.get(base + "hosts/web.js")?.includes("createWebRuntime") ||
        !files.get(base + "typescript/drafts.js")?.includes("drafts.list") ||
        !files
          .get(base + "typescript/stickers.js")
          ?.includes("stickers.image") ||
        !files.get(base + "typescript/messages.js")?.includes("sendSticker") ||
        !files
          .get(base + "typescript/attachments.js")
          ?.includes("attachments.playbackUrl")
      ) {
        throw Error(
          "客户端 SDK 产物过旧，请在 client/sdk 重新执行 npm run build"
        )
      }
      return { define: { "import.meta.env.SDK_BASE": JSON.stringify(base) } }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split("?")[0] ?? ""
        const data = files.get(name)
        if (!data) return next()
        res.setHeader(
          "Content-Type",
          name.endsWith(".wasm") ? "application/wasm" : "text/javascript"
        )
        res.end(data)
      })
    },
    generateBundle() {
      for (const [key, source] of files)
        this.emitFile({ type: "asset", fileName: key.slice(1), source })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    clientVersionManifestPlugin(clientBuildCommit),
    sdkAssets(),
  ],
  server: {
    fs: {
      allow: [
        __dirname,
        path.resolve(__dirname, "../../assets"),
        path.resolve(__dirname, "../shared"),
        path.resolve(__dirname, "../integrations"),
        path.resolve(__dirname, "../sdk/dist"),
      ],
    },
    allowedHosts: ["maosite.cc"],
    port: 20070,
    proxy: {
      "/oidc": {
        target: clientApiProxyTarget,
        changeOrigin: false,
        secure: false,
      },
      "/.well-known/openid-configuration": {
        target: clientApiProxyTarget,
        changeOrigin: false,
        secure: false,
      },
      "/integrations/v1": {
        target: clientApiProxyTarget,
        changeOrigin: false,
        secure: false,
      },
      "/api/client/document/collaboration": {
        changeOrigin: true,
        headers: { Origin: documentCollaborationProxyOrigin },
        rewriteWsOrigin: true,
        secure: false,
        target: documentCollaborationProxyTarget,
        ws: true,
      },
      "/api/app/ws": {
        changeOrigin: true,
        rewriteWsOrigin: true,
        secure: false,
        target: clientApiProxyTarget,
        ws: true,
      },
      "/api/client/v2/ws": {
        changeOrigin: true,
        rewriteWsOrigin: true,
        secure: false,
        target: clientApiProxyTarget,
        ws: true,
      },
      "/api/client/ws": {
        changeOrigin: true,
        rewriteWsOrigin: true,
        secure: false,
        target: clientApiProxyTarget,
        ws: true,
      },
      "/api/client": {
        changeOrigin: false,
        secure: false,
        target: clientApiProxyTarget,
        ws: true,
      },
    },
  },
  resolve: {
    dedupe: ["livekit-client"],
    alias: {
      ...sdkEntries,
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
