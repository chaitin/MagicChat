import { checkKey, type Files } from '../common/files.js'
import { TransportError } from '../common/protocol.js'

export async function webFiles(account: string): Promise<Files> {
  // OPFS 的 SQLite 文件池独占自己的目录；附件不能放在 VFS 的管理目录中。
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle('attachments-' + account, { create: true })
  const uris = new Map<string, string>()
  const release = (key: string) => {
    const uri = uris.get(key)
    if (uri) URL.revokeObjectURL(uri)
    uris.delete(key)
  }
  const open = (name: string) => dir.getFileHandle(name)
  const read = async (name: string) => (await open(name)).getFile()
  const temp = (id: string, staged: boolean) => checkKey(id) + (staged ? '.upload' : '.part')
  async function discard(name: string) {
    try {
      await dir.removeEntry(name)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
    }
  }
  async function write(name: string, stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
    const handle = await dir.getFileHandle(name, { create: true })
    const sink = await handle.createWritable()
    try {
      await stream.pipeTo(sink, { signal })
    } catch (error) {
      await discard(name)
      throw error
    }
  }
  async function inspect(id: string, withUri: boolean, contentType?: string) {
    const file = await read(checkKey(id))
    if (withUri && !uris.has(id)) {
      // OPFS 文件没有扩展名；SVG 的 Blob URL 必须用内核校验过的类型。
      const blob = contentType ? file.slice(0, file.size, contentType) : file
      uris.set(id, URL.createObjectURL(blob))
    }
    return { sizeBytes: file.size, localUri: withUri ? uris.get(id) : undefined }
  }
  return {
    release,
    close() {
      for (const id of uris.keys()) release(id)
    },
    async sweep(uploads, cached) {
      const keep = new Set([...uploads.map((id) => temp(id, true)), ...cached])
      for await (const name of dir.keys()) {
        if (/^[0-9a-f-]{36}(\.part|\.upload)?$/.test(name) && !keep.has(name)) await discard(name)
      }
    },
    async stat(items, withUri) {
      return Promise.all(
        items.map(async ({ fileId, contentType }) => {
          try {
            return await inspect(fileId, withUri, contentType)
          } catch (error) {
            if (error instanceof DOMException && error.name === 'NotFoundError') {
              release(fileId)
              return null
            }
            throw error
          }
        }),
      )
    },
    async remove(ids) {
      for (const id of ids) {
        release(id)
        await discard(checkKey(id))
      }
    },
    async stage(key, source, limit) {
      const url = new URL(source)
      if (url.protocol !== 'blob:' || url.origin !== location.origin)
        throw new TransportError('invalid_source')
      const result = await fetch(url)
      const size = Number(result.headers.get('content-length'))
      if (!result.ok || !result.body || !Number.isSafeInteger(size) || size <= 0 || size > limit)
        throw new TransportError('invalid_size')
      await write(temp(key, true), result.body)
      if ((await read(temp(key, true))).size !== size) throw new TransportError('size_mismatch')
      return size
    },
    async staged(id, type) {
      const file = await read(temp(id, true))
      return file.slice(0, file.size, type)
    },
    write: (id, stream, signal) => write(temp(id, false), stream, signal),
    avatarPart: (id) => read(temp(id, false)),
    discard: (id, staged) => discard(temp(id, staged)),
    async commit(id, source, staged, size, contentType) {
      const intermediate = temp(source, staged)
      const file = await read(intermediate)
      if (file.size !== size) throw new TransportError('size_mismatch')
      release(id)
      checkKey(id)
      const handle = (await open(intermediate)) as FileSystemFileHandle & {
        move?: (directory: FileSystemDirectoryHandle, name: string) => Promise<void>
      }
      // Safari 即使在同一目录内改名，也要求显式传入目标目录。
      if (handle.move) await handle.move(dir, id)
      else {
        // 不支持 move 的浏览器依靠 createWritable 在 close 时提交新文件。
        await write(id, file.stream())
        await discard(intermediate)
      }
      return inspect(id, true, contentType)
    },
  }
}
