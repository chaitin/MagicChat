import { mkdir, lstat, rm, rename, readdir, copyFile, link } from 'node:fs/promises'
import { createWriteStream, openAsBlob, constants } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { TransportError } from '../common/protocol.js'
import { checkKey, type Files } from '../common/files.js'

export async function nodeFiles(directory: string, key: string): Promise<Files> {
  const folder = join(directory, key, 'attachments')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const path = (id: string) => join(folder, checkKey(id))
  const temp = (id: string, staged: boolean) => path(id) + (staged ? '.upload' : '.part')
  return {
    async sweep(uploads, cached) {
      const keep = new Set([...uploads.map((id) => id + '.upload'), ...cached])
      for (const name of await readdir(folder)) {
        if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(\.part|\.upload)?$/.test(name) && !keep.has(name))
          await rm(join(folder, name), { force: true })
      }
    },
    async write(id, stream, signal) {
      const file = temp(id, false)
      await rm(file, { force: true })
      await pipeline(stream, createWriteStream(file, { flags: 'wx', mode: 0o600, flush: true }), { signal })
    },
    async stage(key, source, limit) {
      const file = source.startsWith('file:') ? fileURLToPath(source) : source
      if (!isAbsolute(file)) throw new TransportError('invalid_source')
      const info = await lstat(file)
      if (!info.isFile() || !info.size || info.size > limit) throw new TransportError('invalid_size')
      const dest = temp(key, true)
      await copyFile(file, dest, constants.COPYFILE_EXCL)
      if ((await lstat(dest)).size !== info.size) throw new TransportError('size_mismatch')
      return info.size
    },
    staged: (id, type) => openAsBlob(temp(id, true), { type }),
    async preview(id, source, size) {
      const from = temp(source, true),
        dest = path(id)
      const info = await lstat(from)
      if (!info.isFile() || info.size !== size) throw new TransportError('size_mismatch')
      await link(from, dest).catch(async (error: NodeJS.ErrnoException) => {
        if (!['EPERM', 'ENOTSUP', 'EXDEV'].includes(error.code ?? '')) throw error
        await copyFile(from, dest, constants.COPYFILE_EXCL)
      })
      return { sizeBytes: size, localUri: pathToFileURL(dest).href }
    },
    avatarPart: (id) => openAsBlob(temp(id, false)),
    async commit(id, source, staged, size) {
      const from = temp(source, staged),
        dest = path(id)
      const info = await lstat(from)
      if (!info.isFile() || info.size !== size) throw new TransportError('size_mismatch')
      await rename(from, dest)
      return { sizeBytes: size, localUri: pathToFileURL(dest).href }
    },
    async discard(id, staged) {
      await rm(temp(id, staged), { force: true })
    },
    async stat(items, open) {
      return Promise.all(
        items.map(async ({ fileId }) => {
          const file = path(fileId)
          try {
            const info = await lstat(file)
            return info.isFile()
              ? { sizeBytes: info.size, localUri: open ? pathToFileURL(file).href : undefined }
              : null
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw e
          }
        }),
      )
    },
    async remove(ids) {
      for (const id of ids) await rm(path(id), { force: true })
    },
  }
}
