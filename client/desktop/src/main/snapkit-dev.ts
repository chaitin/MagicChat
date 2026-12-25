import { execFile } from "node:child_process"
import { watch } from "node:fs"
import { copyFile, cp, mkdir, rename, stat } from "node:fs/promises"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { ScreenshotSDK } from "./screenshot-provider"

const run = promisify(execFile)

// 只允许显式启用的开发实例从固定的同级仓库加载原生代码。
export function liveEnabled(packaged: boolean, args: readonly string[]) {
  return !packaged && args.includes("--snapkit-dev")
}

export function nativeTarget(platform: NodeJS.Platform, arch: string) {
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null
  if (!cpu) throw new Error("不支持的处理器架构")
  if (platform === "darwin")
    return [cpu + "-apple-darwin", "libsnapkit_napi.dylib", "darwin-universal"]
  if (platform === "win32" && arch === "x64")
    return ["x86_64-pc-windows-msvc", "snapkit_napi.dll", "win32-x64"]
  if (platform === "linux")
    return [cpu + "-unknown-linux-gnu", "libsnapkit_napi.so", "linux-" + arch]
  throw new Error("此平台不支持 SnapKit 联调")
}

export async function compileLocal(root: string) {
  const [triple, library, label] = nativeTarget(process.platform, process.arch)
  const target = path.join(root, "target")
  const env = { ...process.env }
  // 从 Finder / LaunchServices 打开的 Electron 通常没有交互式 shell 的 PATH。
  if (process.platform === "darwin") env.PATH = path.join(homedir(), ".cargo/bin") + ":" + env.PATH
  await run(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "-p",
      "snapkit-napi",
      "--target",
      triple,
      "--target-dir",
      target,
    ],
    { cwd: root, env, windowsHide: true },
  )
  const libraryPath = path.join(target, triple, "release", library)
  const indexPath = path.join(root, "packages/snapkit/index.cjs")
  return { libraryPath, indexPath, label, target }
}

// 只在新进程第一次加载前复制。运行中的 .node 不可原地覆盖或清 require 缓存重载。
export async function loadLocal(
  build: Awaited<ReturnType<typeof compileLocal>>,
): Promise<ScreenshotSDK> {
  const dir = path.join(build.target, "magicchat-dev", build.label)
  await mkdir(path.join(dir, "native"), { recursive: true })
  const binding = path.join(dir, "native", "snapkit-" + build.label + ".node")
  const index = path.join(dir, "index.cjs")
  // 预览只在新版 SDK 中存在；整组复制窗口页面、预加载脚本与离线导出实现。
  const preview = path.join(path.dirname(build.indexPath), "preview")
  const folder = await stat(preview).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (folder?.isDirectory()) await cp(preview, path.join(dir, "preview"), { recursive: true })
  for (const [from, to] of [
    [build.libraryPath, binding],
    // 0.3.1 起，入口从相邻的 package.json 读取版本和原生构建标识。
    [path.join(path.dirname(build.indexPath), "package.json"), path.join(dir, "package.json")],
    [build.indexPath, index],
  ]) {
    const tmp = to + "." + process.pid + ".tmp"
    await copyFile(from, tmp)
    await rename(tmp, to)
  }
  return createRequire(index)(index)
}

// 多次保存合并编译，编译期间再次保存时只处理最后一轮的结果。
export function rebuildQueue(
  build: () => Promise<unknown>,
  ready: () => void,
  failed: (error: unknown) => void,
  delay = 300,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let dirty = false
  let stopped = false
  async function flush() {
    if (running || stopped) return
    running = true
    dirty = false
    try {
      await build()
      if (!dirty && !stopped) {
        stopped = true
        ready()
      }
    } catch (error) {
      if (!stopped) failed(error)
    } finally {
      running = false
      if (dirty && !stopped) changed()
    }
  }
  function changed() {
    if (stopped) return
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(flush, delay)
  }
  return {
    changed,
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}

export function affectsSnapKitBuild(subdir: string, file: string | null) {
  if (!file) return true
  if (!subdir) return ["Cargo.toml", "Cargo.lock", "build.rs"].includes(file)
  if (subdir === "packages/snapkit") {
    return (
      ["index.cjs", "package.json"].includes(file) ||
      file.replaceAll("\\", "/").startsWith("preview/")
    )
  }
  return /\.(rs|m|h|inc|toml|wgsl|svg|png|ttf|otf)$/.test(file)
}

export function watchLocal(root: string, afterBuild: () => void) {
  const queue = rebuildQueue(
    () => compileLocal(root),
    afterBuild,
    (err) => console.error("[SnapKit 联调] 编译失败，继续使用上次加载的版本", err),
  )
  const watchers: ReturnType<typeof watch>[] = []
  const stop = () => {
    queue.stop()
    for (const watcher of watchers) watcher.close()
  }
  try {
    for (const subdir of ["", "src", "crates/snapkit-napi", "macos", "packages/snapkit"]) {
      const watcher = watch(
        path.join(root, subdir),
        { recursive: !!subdir, persistent: false },
        (_, file) => {
          if (affectsSnapKitBuild(subdir, file)) queue.changed()
        },
      )
      watcher.on("error", (err) => {
        stop()
        console.error("[SnapKit 联调] 监听停止", err)
      })
      watchers.push(watcher)
    }
  } catch (error) {
    stop()
    throw error
  }
  return stop
}
