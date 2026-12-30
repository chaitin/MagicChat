import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { createReadStream } from "node:fs"
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  rename,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SavedFileManager } from "../src/main/sdk/saved-file-manager.ts"

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "jiying-saved-")))
  const root = join(base, "独立数据"),
    folder = join(base, "下载目录")
  await Promise.all([mkdir(root), mkdir(folder)])
  const path = join(folder, "文档 甲.bin"),
    source = join(root, "模拟 SDK 缓存")
  const bytes = Buffer.from("123456789")
  await writeFile(source, bytes)
  const log: string[] = [],
    shown: string[] = []
  const abort = new AbortController()
  const io = {
    async openStream() {
      log.push("读缓存")
      const stream = createReadStream(source)
      return {
        stream,
        start: 0,
        end: bytes.length - 1,
        contentLength: bytes.length,
        sizeBytes: bytes.length,
      }
    },
  }
  const manager = new SavedFileManager(root, io)
  t.after(async () => {
    manager.close()
    await rm(base, { recursive: true, force: true })
  })
  const request = {
    account: "甲",
    fileId: "f1",
    signal: abort.signal,
    async choose() {
      log.push("选址")
      return path
    },
    async acquire() {
      log.push("获取")
      return {
        signal: abort.signal,
        handle: {
          sizeBytes: bytes.length,
          localUri: "不能从此处直接读取",
          release: async () => {},
        },
      }
    },
  }
  return {
    manager,
    request,
    path,
    root,
    folder,
    source,
    log,
    shown,
    bytes,
    abort,
    show: (file: string) => shown.push(file),
  }
}

test("另存前先选位置，取消不下载；重启后定位已有副本不读取缓存，账号相互隔离", async (t) => {
  const { manager, request, path, source, log, shown, bytes, show } = await fixture(t)
  assert.equal(await manager.execute({ ...request, choose: async () => undefined }), false)
  assert.deepEqual(log, [])
  assert.ok(await manager.execute(request))
  assert.deepEqual(log, ["选址", "获取", "读缓存"])
  assert.deepEqual(await readFile(path), bytes)
  await unlink(source)
  manager.close()
  assert.ok(manager.has("甲", "f1"))
  assert.equal(manager.has("乙", "f1"), false)
  assert.equal(manager.has("甲", "f2"), false)
  await manager.execute(request, show)
  assert.deepEqual(shown, [path])
  assert.equal(log.length, 3)
})

test("丢失的副本只在点击定位时恢复；另存到新位置后只恢复最后一次成功保存的路径", async (t) => {
  const { manager, request, path, folder, log, shown, show, bytes } = await fixture(t)
  await manager.execute(request)
  const next = join(folder, "新位置.bin")
  await manager.execute({ ...request, choose: async () => next })
  await assert.rejects(manager.execute(request), { code: "export_failed" })
  await unlink(next)
  assert.ok(manager.has("甲", "f1"))
  assert.deepEqual(await readdir(folder), ["文档 甲.bin"])
  log.length = 0
  await manager.execute(request, show)
  assert.deepEqual(log, ["获取", "读缓存"])
  assert.deepEqual(shown, [next])
  assert.deepEqual(await readFile(next), bytes)
  assert.deepEqual(await readFile(path), bytes)
})

test("同名文件即使等长也不覆盖；原目录被替换或删除时提示重新选址", async (t) => {
  const { manager, request, path, folder, shown, show } = await fixture(t)
  await manager.execute(request)
  await writeFile(path, "987654321")
  const prompts: string[] = []
  const cancel = {
    ...request,
    choose: async (reason?: string) => {
      prompts.push(reason!)
      return undefined
    },
  }
  assert.equal(await manager.execute(cancel, show), false)
  assert.equal(await readFile(path, "utf8"), "987654321")
  await rename(folder, folder + "-移走")
  assert.equal(await manager.execute(cancel, show), false)
  await mkdir(folder)
  assert.equal(await manager.execute(cancel, show), false)
  assert.equal(prompts.filter(Boolean).length, 3)
  assert.deepEqual(shown, [])
  assert.deepEqual(await readdir(folder), [])
})

test("另存失败、取消或权限收回不留下半份副本，也不能写入应用数据目录", async (t) => {
  const { manager, request, root, folder, source, abort, log } = await fixture(t)
  await assert.rejects(manager.execute({ ...request, choose: async () => join(root, "不可写") }), {
    code: "export_failed",
  })
  assert.deepEqual(log, [])
  await writeFile(source, "截断")
  await assert.rejects(manager.execute(request), { code: "size_mismatch" })
  await assert.rejects(
    manager.execute({
      ...request,
      acquire: async () => {
        abort.abort()
        return request.acquire()
      },
    }),
  )
  assert.deepEqual(await readdir(folder), [])
  assert.equal(manager.has("甲", "f1"), false)
})

test("缓存缺失时按授权重新获取，内容不匹配不发布；目标为链接时拒绝跟随", async (t) => {
  const { manager, request, path, folder, source, shown, show, bytes } = await fixture(t)
  await manager.execute(request)
  await unlink(path)
  await unlink(source)
  const reload = {
    ...request,
    acquire: async () => {
      await writeFile(source, "987654321")
      return request.acquire()
    },
  }
  await assert.rejects(manager.execute(reload, show), { code: "size_mismatch" })
  assert.deepEqual(await readdir(folder), [])
  assert.deepEqual(shown, [])
  await manager.execute(
    {
      ...request,
      acquire: async () => {
        await writeFile(source, bytes)
        return request.acquire()
      },
    },
    show,
  )
  assert.deepEqual(shown, [path])
  if (process.platform !== "win32") {
    await unlink(path)
    await symlink(source, path)
    assert.equal(await manager.execute({ ...request, choose: async () => undefined }, show), false)
    assert.deepEqual(shown, [path])
  }
})

test("下载期间同名文件被占用时排他发布失败，待发附件不记录临时编号", async (t) => {
  const { manager, request, path, folder } = await fixture(t)
  await assert.rejects(
    manager.execute({
      ...request,
      acquire: async () => {
        await writeFile(path, "先占用")
        return request.acquire()
      },
    }),
    { code: "export_failed" },
  )
  assert.equal(await readFile(path, "utf8"), "先占用")
  assert.equal(manager.has("甲", "f1"), false)
  await manager.execute({ ...request, fileId: undefined, choose: async () => join(folder, "待发") })
  assert.equal(manager.has("甲", undefined), false)
})
