import { resolve } from "node:path"
import { defineConfig } from "electron-vite"
import renderer from "./vite.renderer.config"

// 独立产物，避免候选版覆盖 out 或被正式 electron-builder 规则收进安装包。
const out = resolve("test-results/sdk-accounts/out")
export default defineConfig({
  main: {
    define: { __SDK_PRIMARY__: "false" },
    build: {
      // 隔离验收目录只复制主进程产物，不能依赖开发机上的拼音库。
      externalizeDeps: { exclude: ["pinyin-pro"] },
      outDir: resolve(out, "main"),
      rollupOptions: {
        preserveEntrySignatures: "strict",
        input: {
          index: resolve("src/main/sdk/main.ts"),
          capture: resolve("src/main/screenshot-provider.ts"),
        },
      },
    },
  },
  preload: {
    define: { __SDK_ACCOUNTS__: "true" },
    build: {
      outDir: resolve(out, "preload"),
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          mediaPreview: resolve("src/preload/media-preview.ts"),
        },
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    ...renderer,
    define: { ...renderer.define, __SDK_RENDERER__: "true" },
    build: { ...renderer.build, outDir: resolve(out, "renderer") },
  },
})
