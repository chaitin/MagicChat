import type { Stats } from "node:fs"
import { lstat, rm } from "node:fs/promises"

// 仅保存在本地待发送记录中，重试时仍能区分同一路径下被替换的文件。
export function fileIdentity(info: Stats) {
  return [info.dev, info.ino, info.birthtimeMs, info.size, info.mtimeMs, info.ctimeMs].join(":")
}

export async function matchesFile(filePath: string, identity: string) {
  const current = await lstat(filePath).catch(() => null)
  return !!current?.isFile() && fileIdentity(current) === identity
}

export async function removeTemporaryMedia(filePath: string, identity?: string) {
  if (identity !== undefined && !(await matchesFile(filePath, identity))) return
  await rm(filePath, { force: true })
}
