import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { clearLegacyDesktopData } from "../src/main/sdk/legacy-cleanup.ts"

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "desktop-legacy-test-"))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, "jiying-desktop-sdk")
  const legacy = join(base, "jiying-desktop-next")
  await mkdir(root)
  return { root, legacy, base }
}

test("没有旧版数据直接启动；旧确认标记不能跳过清理，新版与候选目录保持原样", async (t) => {
  const { root, legacy, base } = await fixture(t)
  await clearLegacyDesktopData(root)
  assert.equal(existsSync(legacy), false)
  await writeFile(join(root, "sdk-first-run-v1"), "1")
  const current = join(root, "app-config.json")
  await writeFile(current, "新版配置")
  const candidate = join(base, "jiying-desktop-sdk-candidate")
  await mkdir(candidate)
  await writeFile(join(candidate, "data"), "候选数据")
  const account = join(legacy, "accounts", "合成账号")
  await mkdir(account, { recursive: true })
  await writeFile(join(account, "chat.sqlite"), "非数据库，不应尝试读取或迁移")
  await writeFile(join(legacy, "app-config.json"), "旧配置")
  await clearLegacyDesktopData(candidate)
  assert.ok(existsSync(account))
  await clearLegacyDesktopData(root)
  await clearLegacyDesktopData(root)
  assert.equal(existsSync(legacy), false)
  assert.equal(await readFile(current, "utf8"), "新版配置")
  assert.equal(await readFile(join(candidate, "data"), "utf8"), "候选数据")
  assert.equal(existsSync(join(root, "accounts")), false)
})

test("旧版仍持有单实例锁时不清理，锁释放后可清掉残留配置和缓存", async (t) => {
  const { root, legacy } = await fixture(t)
  await mkdir(join(legacy, "Cache"), { recursive: true })
  const lock = join(legacy, process.platform === "win32" ? "lockfile" : "SingletonLock")
  if (process.platform === "win32") await writeFile(lock, "")
  else await symlink("host-123", lock)
  await clearLegacyDesktopData(root)
  assert.ok(existsSync(join(legacy, "Cache")))
  await rm(lock)
  await clearLegacyDesktopData(root)
  assert.equal(existsSync(legacy), false)
})

test("不沿旧版根目录或内部链接删除个人文件，也不清理新版指向的目录", async (t) => {
  const { root, legacy, base } = await fixture(t)
  const personal = join(base, "个人文件")
  await mkdir(personal)
  await writeFile(join(personal, "录屏.mp4"), "用户原件")
  await symlink(personal, legacy, "junction")
  await clearLegacyDesktopData(root)
  assert.ok(existsSync(legacy))
  await rm(legacy)
  await mkdir(legacy)
  await symlink(personal, join(legacy, "accounts"), "junction")
  await clearLegacyDesktopData(root)
  assert.equal(existsSync(legacy), false)
  assert.equal(await readFile(join(personal, "录屏.mp4"), "utf8"), "用户原件")
  await mkdir(legacy)
  await rm(root, { recursive: true })
  await symlink(legacy, root, "junction")
  await clearLegacyDesktopData(root)
  assert.ok(existsSync(legacy))
})
