import { cpSync } from "node:fs"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "electron-vite"
import renderer from "./vite.renderer.config"

const directory = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  main: {
    define: { __SDK_PRIMARY__: "true" },
    plugins: [
      {
        name: "meeting-screen-picker",
        buildStart() {
          if (process.platform === "darwin")
            execFileSync(
              process.execPath,
              [path.join(directory, "scripts/build-screen-picker.mjs")],
              { stdio: "inherit" },
            )
        },
        writeBundle() {
          cpSync(
            path.join(directory, "src/meeting-preview"),
            path.join(directory, "out/meeting-preview"),
            { recursive: true },
          )
        },
      },
      {
        name: "stage-desktop-sdk",
        buildStart() {
          execFileSync(process.execPath, [path.join(directory, "scripts/prepare-sdk.mjs")], {
            cwd: directory,
            stdio: "inherit",
          })
        },
      },
    ],
    build: {
      // 隔离验收目录只复制主进程产物，不能依赖开发机上的拼音库。
      externalizeDeps: { exclude: ["pinyin-pro"] },
      rollupOptions: {
        preserveEntrySignatures: "strict",
        input: {
          index: path.join(directory, "src/main/sdk/main.ts"),
          capture: path.join(directory, "src/main/screenshot-provider.ts"),
        },
        external: ["@chaitin/snapkit", "electron-updater"],
      },
    },
  },
  preload: {
    define: { __SDK_ACCOUNTS__: "true" },
    build: {
      rollupOptions: {
        input: {
          index: path.join(directory, "src/preload/index.ts"),
          documentWorkspace: path.join(directory, "src/preload/document-workspace.ts"),
          rtcIncoming: path.join(directory, "src/preload/rtc-incoming.ts"),
          meetingCapture: path.join(directory, "src/preload/meeting-capture.ts"),
          meetingPreview: path.join(directory, "src/preload/meeting-preview.ts"),
          mediaPreview: path.join(directory, "src/preload/media-preview.ts"),
        },
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: { ...renderer, define: { ...renderer.define, __SDK_RENDERER__: "true" } },
})
