import { constants } from 'node:fs'
import { open, link, mkdtemp, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { desktopLease, type ResourceHandle } from '../../typescript/resources/handle.js'
import { SDKError } from '../../typescript/common/types.js'

type Resource = ResourceHandle
export type ReadRange = { start?: number; end?: number; signal?: AbortSignal }

// 路径取自 SDK 签发时的私有记录，不信任可修改的 handle.localUri 或渲染进程提供的路径。
async function openStream(resource: Resource, { start = 0, end, signal }: ReadRange = {}) {
  const lease = desktopLease(resource)
  if (!lease || lease.released.aborted || lease.account.aborted) throw new SDKError('closed')
  const stop = AbortSignal.any([lease.released, lease.account, ...(signal ? [signal] : [])])
  stop.throwIfAborted()
  const size = lease.sizeBytes
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= size ||
    (end !== undefined && (!Number.isSafeInteger(end) || end < start))
  )
    throw new SDKError('invalid_range')
  const last = Math.min(end ?? size - 1, size - 1)
  const file = await open(fileURLToPath(lease.uri), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== size) throw new SDKError('attachment_unavailable')
    stop.throwIfAborted()
    const stream = file.createReadStream({ start, end: last, signal: stop, autoClose: true })
    return { stream, start, end: last, sizeBytes: size, contentLength: last - start + 1 }
  } catch (error) {
    await file.close()
    throw error
  }
}

// 仅接受主进程经用户授权的目标。写完再独占发布，失败或取消不遗留半个目标文件。
async function exportTo(resource: Resource, destination: string, options: { signal?: AbortSignal } = {}) {
  if (!isAbsolute(destination)) throw new SDKError('invalid_destination')
  const temp = await mkdtemp(join(dirname(destination), '.magicchat-export-'))
  const staged = join(temp, 'payload')
  try {
    const { stream, contentLength } = await openStream(resource, options)
    await pipeline(stream, createWriteStream(staged, { flags: 'wx', mode: 0o600, flush: true }), {
      signal: options.signal,
    })
    if (stream.bytesRead !== contentLength) throw new SDKError('size_mismatch')
    options.signal?.throwIfAborted()
    const lease = desktopLease(resource)
    if (!lease || lease.account.aborted || lease.released.aborted) throw new SDKError('closed')
    await link(staged, destination)
    return { sizeBytes: contentLength }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
export const desktopResources = { openStream, exportTo }
