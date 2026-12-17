import path from "path"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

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
        "typescript/drafts.js",
        "hosts/web-worker.js",
        "hosts/sqlite/index.mjs",
        "typescript/index.js",
      ]) {
        if (!files.has(base + name))
          throw Error(
            "缺少 SDK 资源，请先在 client/sdk 运行 npm run build：" + name
          )
      }
      if (!files.get(base + "hosts/web.js")?.includes("createWebRuntime") ||
          !files.get(base + "typescript/drafts.js")?.includes("drafts.list") ||
          !files.get(base + "typescript/attachments.js")?.includes("attachments.playbackUrl")) {
        throw Error("客户端 SDK 产物过旧，请在 client/sdk 重新执行 npm run build")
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
      ],
    },
    allowedHosts: ["maosite.cc"],
    port: 20070,
    proxy: {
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
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
