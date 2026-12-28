import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"
import react from "@vitejs/plugin-react"
import tailwind from "@tailwindcss/vite"
import { runIsolated } from "./isolated.mjs"
const base = resolve("test-results")
mkdirSync(base, { recursive: true })
const root = mkdtempSync(join(base, "visual-"))
const version = process.argv[2] ?? "316a6191"
if (!/^[0-9a-f]{7,40}$/.test(version)) throw Error("请提供 Git 基准提交号")
const work = join(root, "work")
console.log("对照图目录：" + root)
try {
  for (const name of ["original", "sdk"]) {
    const sdk = name === "sdk",
      temp = join(work, name),
      app = join(temp, "client/desktop"),
      renderer = join(app, "src/renderer")
    mkdirSync(app, { recursive: true })
    if (sdk) {
      for (const path of ["src/renderer", "src/shared", "package.json"])
        cpSync(resolve(path), join(app, path), { recursive: true })
    } else {
      const archive = execFileSync(
        "git",
        [
          "archive",
          version,
          "client/desktop/src/renderer",
          "client/desktop/src/shared",
          "client/desktop/package.json",
        ],
        { cwd: resolve("../.."), maxBuffer: 64000000 },
      )
      execFileSync("tar", ["-x", "-C", temp], { input: archive })
    }
    symlinkSync(resolve("../shared"), join(temp, "client/shared"), "dir")
    symlinkSync(resolve("../../assets"), join(temp, "assets"), "dir")
    cpSync(fileURLToPath(new URL("./ui-sample.jsx", import.meta.url)), join(renderer, "sample.jsx"))
    writeFileSync(
      join(renderer, "sample-entry.js"),
      sdk
        ? "export {SdkReadPage as Page} from './features/chat/sdk-read-page'"
        : "export {ChatPage as Page} from './features/chat/chat-page'",
    )
    writeFileSync(
      join(renderer, "index.html"),
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'none\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; font-src \'self\' data:"></head><body><div id="root"></div><script type="module" src="./sample.jsx"></script></body></html>',
    )
    await build({
      configFile: false,
      root: renderer,
      base: "./",
      logLevel: "error",
      plugins: [react(), tailwind()],
      resolve: { alias: { "@": renderer } },
      define: { __SAMPLE_SDK__: String(sdk) },
      build: { outDir: join(temp, "out"), minify: false },
    })
  }
  runIsolated(root, { ...process.env }, [
    process.execPath,
    resolve("scripts/sdk-probe/ui-capture.mjs"),
    root,
  ])
} finally {
  rmSync(work, { recursive: true, force: true })
}
