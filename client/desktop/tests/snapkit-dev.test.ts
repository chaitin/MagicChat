import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import {
  affectsSnapKitBuild,
  liveEnabled,
  loadLocal,
  nativeTarget,
  rebuildQueue,
} from "../src/main/snapkit-dev.ts"

test("长截图桥接文件和面板源文件都触发重编译，产物不触发", () => {
  assert.equal(affectsSnapKitBuild("macos", "scroll.inc"), true)
  assert.equal(affectsSnapKitBuild("macos", "panel.m"), true)
  assert.equal(affectsSnapKitBuild("packages/snapkit", "native/test.node"), false)
  assert.equal(affectsSnapKitBuild("packages/snapkit", "preview/index.html"), true)
  assert.equal(affectsSnapKitBuild("packages/snapkit", "preview\\preload.cjs"), true)
  assert.equal(affectsSnapKitBuild("", "target"), false)
})

test("联调副本从同一份源码加载入口和版本信息，不依赖旧缓存", async (t) => {
  const target = await mkdtemp(path.join(tmpdir(), "snapkit-dev-"))
  t.after(() => rm(target, { recursive: true, force: true }))
  const indexPath = path.join(target, "index.cjs")
  const libraryPath = path.join(target, "test.node")
  await writeFile(libraryPath, "不加载真实二进制")
  await writeFile(path.join(target, "package.json"), JSON.stringify({ version: "0.3.1" }))
  await writeFile(
    indexPath,
    'const { version } = require("./package.json"); exports.version = version; exports.createSnapKit = () => ({ version })',
  )
  const sdk = await loadLocal({ target, indexPath, libraryPath, label: "test" })
  assert.equal(sdk.version, "0.3.1")
  assert.deepEqual(sdk.createSnapKit(), { version: "0.3.1" })
  await mkdir(path.join(target, "preview"))
  await writeFile(path.join(target, "preview", "index.html"), "录屏预览")
  await loadLocal({ target, indexPath, libraryPath, label: "new" })
  assert.equal(
    await readFile(path.join(target, "magicchat-dev", "new", "preview", "index.html"), "utf8"),
    "录屏预览",
  )
})

test("联调只允许未打包的显式启动，不能从参数注入库路径", () => {
  assert.equal(liveEnabled(true, ["--snapkit-dev"]), false)
  assert.equal(liveEnabled(false, []), false)
  assert.equal(liveEnabled(false, ["--snapkit-dev=/tmp/foo"]), false)
  assert.equal(liveEnabled(false, ["--snapkit-dev"]), true)
  assert.deepEqual(nativeTarget("darwin", "arm64"), [
    "aarch64-apple-darwin",
    "libsnapkit_napi.dylib",
    "darwin-universal",
  ])
  assert.equal(nativeTarget("darwin", "x64")[0], "x86_64-apple-darwin")
  assert.equal(nativeTarget("win32", "x64")[2], "win32-x64")
  assert.equal(nativeTarget("linux", "arm64")[2], "linux-arm64")
})

test("连续保存只编译一次；编译中又保存不加载过期结果", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let builds = 0,
    restarts = 0
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const queue = rebuildQueue(
    () => {
      builds++
      return wait
    },
    () => {
      restarts++
    },
    (error) => assert.fail(String(error)),
  )
  queue.changed()
  queue.changed()
  t.mock.timers.tick(300)
  assert.equal(builds, 1)
  queue.changed()
  t.mock.timers.tick(300)
  assert.equal(builds, 1)
  release()
  await wait
  assert.equal(restarts, 0)
  t.mock.timers.tick(300)
  await wait
  assert.equal(builds, 2)
  assert.equal(restarts, 1)
  queue.changed()
  t.mock.timers.tick(300)
  await wait
  assert.equal(restarts, 1)
})

test("编译报错保留运行中版本，修好后再重启", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let errors = 0,
    restarts = 0
  const queue = rebuildQueue(
    async () => {
      if (!errors) throw new Error("未完成编辑")
    },
    () => {
      restarts++
    },
    () => {
      errors++
    },
  )
  queue.changed()
  t.mock.timers.tick(300)
  await Promise.resolve()
  assert.equal(errors, 1)
  assert.equal(restarts, 0)
  queue.changed()
  t.mock.timers.tick(300)
  await Promise.resolve()
  assert.equal(restarts, 1)
})

test("退出时丢弃仍在等待的更新", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let restarts = 0
  const queue = rebuildQueue(
    async () => {},
    () => {
      restarts++
    },
    (error) => assert.fail(String(error)),
  )
  queue.changed()
  t.mock.timers.tick(300)
  queue.stop()
  await Promise.resolve()
  assert.equal(restarts, 0)
})
