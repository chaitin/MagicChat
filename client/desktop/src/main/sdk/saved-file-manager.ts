import { createHash } from "node:crypto"
import { constants, createWriteStream } from "node:fs"
import { access, copyFile, link, lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pipeline } from "node:stream/promises"
import type { desktopResources } from "@magicchat/client-sdk/desktop"
import { AuthFailure } from "../../shared/auth.ts"
import type { Lease } from "./media-store.ts"

type Saved = { path: string; folder: string; bytes: number; digest: string }
type SaveRequest = {
  account: string
  fileId?: string
  signal: AbortSignal
  choose: (reason?: string) => Promise<string | undefined>
  acquire: () => Promise<Pick<Lease, "handle" | "signal">>
}
const conflict = () => new AuthFailure("export_failed", "未能另存，请选择新的文件名和可写目录。")
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code

// 固定真实父目录及其身份；盘符被复用、目录被替换或改成链接时不能静默恢复。
async function destination(path: string, root: string) {
  if (!isAbsolute(path)) throw conflict()
  const parent = await realpath(dirname(path))
  const rel = relative(await realpath(root), parent)
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) throw conflict()
  const info = await stat(parent, { bigint: true })
  if (!info.isDirectory()) throw conflict()
  return { path: join(parent, basename(path)), folder: info.dev + ":" + info.ino }
}

async function inspect(saved: Saved, root: string, signal: AbortSignal) {
  const target = await destination(saved.path, root)
  if (target.path !== saved.path || target.folder !== saved.folder) return "changed"
  const info = await lstat(saved.path).catch((error) => {
    if (code(error) !== "ENOENT") throw error
    return null
  })
  if (!info) {
    await access(dirname(saved.path), constants.W_OK)
    return "missing"
  }
  if (!info.isFile() || info.size !== saved.bytes) return "changed"
  const file = await open(saved.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const digest = createHash("sha256")
    for await (const chunk of file.createReadStream({ signal, autoClose: false }))
      digest.update(chunk)
    const after = await lstat(saved.path)
    return after.isFile() &&
      after.dev === info.dev &&
      after.ino === info.ino &&
      after.mtimeMs === info.mtimeMs &&
      digest.digest("hex") === saved.digest
      ? "same"
      : "changed"
  } finally {
    await file.close()
  }
}

// 绝不链接 SDK 缓存。只链接自己写完的临时副本，不支持硬链接的卷改为排他复制。
async function publish(source: string, path: string) {
  try {
    await link(source, path)
  } catch (error) {
    if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EXDEV"].includes(code(error) ?? ""))
      throw error
    await copyFile(source, path, constants.COPYFILE_EXCL)
  }
}

export class SavedFileManager {
  private readonly root: string
  private readonly io: Pick<typeof desktopResources, "openStream">
  private db?: DatabaseSync

  constructor(root: string, io: Pick<typeof desktopResources, "openStream">) {
    this.root = root
    this.io = io
  }

  private database() {
    if (!this.db) {
      const db = new DatabaseSync(join(this.root, "saved-files.sqlite"))
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS saved_files (
          account TEXT NOT NULL, file_id TEXT NOT NULL, path TEXT NOT NULL, folder TEXT NOT NULL,
          bytes INTEGER NOT NULL, digest TEXT NOT NULL, saved_at INTEGER NOT NULL,
          PRIMARY KEY (account, file_id))`)
        this.db = db
      } catch (error) {
        db.close()
        throw error
      }
    }
    return this.db
  }

  private record(account: string, fileId?: string) {
    if (!fileId) return
    return this.database()
      .prepare(
        "SELECT path, folder, bytes, digest FROM saved_files WHERE account = ? AND file_id = ?",
      )
      .get(account, fileId) as Saved | undefined
  }

  has(account: string, fileId?: string) {
    return !!this.record(account, fileId)
  }

  // 只有用户主动点击定位才检查磁盘。已存在且未改动的文件不需要重新获取 SDK 资源。
  async execute(request: SaveRequest, reveal?: (path: string) => void) {
    const { account, fileId, signal } = request
    signal.throwIfAborted()
    const saved = reveal && this.record(account, fileId)
    let restore: Saved | undefined
    if (saved) {
      const state = await inspect(saved, this.root, signal).catch(() => "changed")
      signal.throwIfAborted()
      if (state === "same") {
        reveal(saved.path)
        return true
      }
      if (state === "missing") restore = saved
    }
    const path =
      restore?.path ??
      (await request.choose(saved ? "原文件或目录已变化，请另选保存位置" : undefined))
    signal.throwIfAborted()
    if (!path) return false
    const target = await destination(path, this.root).catch(() => {
      throw conflict()
    })
    const occupied = await lstat(target.path).then(
      () => true,
      (e) => code(e) !== "ENOENT",
    )
    if (occupied || (restore && restore.folder !== target.folder)) throw conflict()
    signal.throwIfAborted()
    const lease = await request.acquire()
    const stop = AbortSignal.any([signal, lease.signal])
    stop.throwIfAborted()
    // 下载可能耗时很久，不能假设对话框选中的目录仍然指向原处。
    const ready = await destination(target.path, this.root).catch(() => {
      throw conflict()
    })
    if (target.folder !== ready.folder || target.path !== ready.path) throw conflict()
    stop.throwIfAborted()
    const temp = await mkdtemp(join(dirname(target.path), ".jiying-save-")).catch(() => {
      throw conflict()
    })
    const staged = join(temp, "payload")
    let digest: string
    try {
      const hash = createHash("sha256")
      const { stream, contentLength } = await this.io.openStream(lease.handle, { signal: stop })
      const output = createWriteStream(staged, { flags: "wx", mode: 0o600, flush: true })
      stream.on("data", (chunk) => hash.update(chunk))
      await pipeline(stream, output, { signal: stop })
      digest = hash.digest("hex")
      if (
        output.bytesWritten !== contentLength ||
        contentLength !== lease.handle.sizeBytes ||
        (restore && (restore.digest !== digest || restore.bytes !== contentLength))
      )
        throw new AuthFailure("size_mismatch", "附件内容与原记录不符，未保存。")
      const latest = await destination(target.path, this.root)
      if (target.folder !== latest.folder || target.path !== latest.path) throw conflict()
      stop.throwIfAborted()
      await publish(staged, target.path)
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      throw conflict()
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => {})
    }
    stop.throwIfAborted()
    // 待发消息尚无稳定的文件 ID，只允许手动另存，不持久化可复用的本地队列号。
    if (fileId) {
      try {
        this.database()
          .prepare(
            `INSERT OR REPLACE INTO saved_files
          (account, file_id, path, folder, bytes, digest, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            account,
            fileId,
            target.path,
            target.folder,
            lease.handle.sizeBytes,
            digest,
            Date.now(),
          )
      } catch {
        throw new AuthFailure("storage", "文件已保存，但未能记录位置。")
      }
    }
    reveal?.(target.path)
    return true
  }

  close() {
    this.db?.close()
    this.db = undefined
  }
}
