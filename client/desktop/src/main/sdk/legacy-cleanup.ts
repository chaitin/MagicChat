import { lstatSync } from "node:fs"
import { rm } from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"

// 仅由正式主进程从自己的 userData 定位旧版兄弟目录，不读取旧库或配置中的任何路径。
export async function clearLegacyDesktopData(root: string) {
  if (!isAbsolute(root) || basename(root) !== "jiying-desktop-sdk") return
  const legacy = join(dirname(root), "jiying-desktop-next")
  const old = lstatSync(legacy, { throwIfNoEntry: false })
  if (!old?.isDirectory()) return
  const current = lstatSync(root)
  if (!current.isDirectory() || (old.dev === current.dev && old.ino === current.ino)) return

  // 两版的单实例锁各自独立。Linux 的 SingletonLock 是指向主机名和 PID 的悬空链接。
  for (const name of ["SingletonLock", "lockfile"]) {
    if (lstatSync(join(legacy, name), { throwIfNoEntry: false })) return
  }
  await rm(legacy, { recursive: true, force: true, maxRetries: 2 })
}
