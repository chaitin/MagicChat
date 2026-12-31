import { mkdtemp, rm, writeFile, copyFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "vite"
import react from "@vitejs/plugin-react"
import electron from "electron"

const root = path.resolve(import.meta.dirname, "../..")
const temporary = await mkdtemp(path.join(os.tmpdir(), "document-workspace-test-"))
try {
  await build({
    configFile: false,
    root,
    build: {
      ssr: "src/main/document-workspace.ts",
      outDir: temporary,
      emptyOutDir: true,
      rollupOptions: {
        external: ["electron"],
        output: { format: "esm", entryFileNames: "workspace.mjs" },
      },
    },
  })
  await build({
    configFile: false,
    root,
    plugins: [react()],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: { alias: { "@": path.join(root, "src/renderer") } },
    build: {
      outDir: temporary,
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: path.join(root, "tests/electron/document-workspace-renderer.jsx"),
        name: "WorkspaceRendererTest",
        formats: ["iife"],
        fileName: () => "renderer-test.js",
      },
    },
  })
  const preload = path.join(temporary, "preload.cjs")
  await writeFile(
    preload,
    "const { contextBridge, ipcRenderer } = require('electron');contextBridge.exposeInMainWorld('documentHost',{setDirty(value){ipcRenderer.send('document-workspace:dirty',value)}})",
  )
  await writeFile(
    path.join(temporary, "package.json"),
    JSON.stringify({ type: "module", main: "runtime.mjs" }),
  )
  await copyFile(
    fileURLToPath(new URL("./document-workspace-runtime.mjs", import.meta.url)),
    path.join(temporary, "runtime.mjs"),
  )
  const child = spawn(electron, [temporary], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      DOCUMENT_WORKSPACE_TEST_BUNDLE: pathToFileURL(path.join(temporary, "workspace.mjs")).href,
      DOCUMENT_WORKSPACE_TEST_DATA: path.join(temporary, "profile"),
      DOCUMENT_WORKSPACE_TEST_PRELOAD: preload,
      DOCUMENT_WORKSPACE_TEST_RENDERER: path.join(temporary, "renderer-test.js"),
    },
  })
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", (code) => resolve(code))
  })
  if (code !== 0) process.exitCode = code || 1
} finally {
  await rm(temporary, { recursive: true, force: true })
}
