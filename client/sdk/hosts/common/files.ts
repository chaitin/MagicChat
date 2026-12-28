import type { Frame } from './protocol.js'
import { TransportError } from './protocol.js'
export interface Upload {
  key: string
  field: string
  name: string
  contentType: string
  sizeBytes: number
  fields: Record<string, string>
}
export interface LocalItem {
  fileId: string
  sizeBytes: number
  contentType?: string
}
export interface FileStat {
  sizeBytes: number
  localUri?: string
}
export type FileOperation =
  | ({ action: 'preview'; source: string } & LocalItem)
  | { action: 'avatar'; fileId: string; url: string; limit: number }
  | ({ action: 'avatarText' } & LocalItem)
  | ({ action: 'download'; url: string } & LocalItem)
  | { action: 'cancel' | 'release'; fileId: string }
  | ({ action: 'commit'; source: string; staged: boolean } & LocalItem)
  | { action: 'discard'; fileId: string; staged: boolean }
  | { action: 'stage'; fileId: string; source: string; limit: number }
  | { action: 'sweep'; uploads: string[]; cached: string[] }
  | { action: 'stat'; items: LocalItem[]; open: boolean }
  | { action: 'remove'; ids: string[] }
export interface Files {
  preview?(id: string, source: string, size: number, type: string): Promise<FileStat>
  stat(items: LocalItem[], open: boolean): Promise<(FileStat | null)[]>
  remove(ids: string[]): Promise<void>
  stage(key: string, source: string, limit: number): Promise<number>
  staged(key: string, type: string): Promise<Blob>
  avatarPart?(key: string): Promise<Blob>
  write(id: string, stream: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void>
  commit(id: string, source: string, staged: boolean, size: number, contentType?: string): Promise<FileStat>
  discard(id: string, staged: boolean): Promise<void>
  sweep?(uploads: string[], cached: string[]): Promise<void>
  release?(id: string): void
  close?(): void
}
export function checkKey(key: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key)) throw new Error('invalid_file_id')
  return key
}
// 公开图片共享无凭据下载与流式大小限制，不能走会轮换凭据的认证请求。
export async function readPublicImage(
  serverUrl: string,
  endpoint: URL,
  limit: number,
  signal: AbortSignal,
  write: (stream: ReadableStream<Uint8Array>) => Promise<void>,
) {
  const local =
    endpoint.origin === new URL(serverUrl).origin &&
    endpoint.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if ((endpoint.protocol !== 'https:' && !local) || endpoint.username || endpoint.password || endpoint.hash)
    throw new TransportError('invalid_url')
  const response = await fetch(endpoint, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  })
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new TransportError([401, 403, 404, 410].includes(response.status) ? 'url_expired' : 'avatar_download')
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (!contentType.startsWith('image/') || Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    throw new TransportError('invalid_avatar')
  }
  let sizeBytes = 0
  const header: number[] = []
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, sink) {
        sizeBytes += chunk.byteLength
        if (sizeBytes > limit) throw new TransportError('invalid_size')
        if (header.length < 16) header.push(...chunk.subarray(0, 16 - header.length))
        sink.enqueue(chunk)
      },
    }),
  )
  await write(stream)
  signal.throwIfAborted()
  return { sizeBytes, contentType, header }
}
export function fileRuntime(files: Files | undefined, send: (frame: Frame) => void, serverUrl?: string) {
  const active = new Map<string, AbortController>()
  async function avatar({ fileId, url, limit }: { fileId: string; url: string; limit: number }) {
    checkKey(fileId)
    if (!serverUrl) throw new TransportError('unsupported_host')
    const endpoint = new URL(url, serverUrl + '/')
    const abort = new AbortController()
    active.set(fileId, abort)
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)])
    try {
      return await readPublicImage(serverUrl, endpoint, limit, signal, (stream) => files!.write(fileId, stream, signal))
    } finally {
      active.delete(fileId)
    }
  }
  function progress(transferId: string, direction: 'upload' | 'download', bytes: number, totalBytes: number) {
    send({ t: 'transfer', value: { transferId, direction, bytes, totalBytes } })
  }
  async function download({ fileId, sizeBytes, url }: LocalItem & { url: string }) {
    const endpoint = new URL(url)
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
      throw new TransportError('invalid_url')
    const abort = new AbortController()
    active.set(fileId, abort)
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30 * 60 * 1000)])
    try {
      // 预签名 URL 属于独立的对象存储请求。禁止附带业务 Cookie、Bearer 或跟随重定向。
      const response = await fetch(endpoint, {
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      })
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        throw new TransportError([401, 403, 404].includes(response.status) ? 'url_expired' : 'network')
      }
      let bytes = 0,
        last = 0
      const counted = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, stream) {
            bytes += chunk.byteLength
            if (bytes > sizeBytes) throw new TransportError('size_mismatch')
            stream.enqueue(chunk)
            if (Date.now() - last >= 120 || bytes === sizeBytes) {
              last = Date.now()
              progress(fileId, 'download', bytes, sizeBytes)
            }
          },
        }),
      )
      await files!.write(fileId, counted, signal)
      if (bytes !== sizeBytes) throw new TransportError('size_mismatch')
      signal.throwIfAborted()
      return { sizeBytes: bytes }
    } catch (error) {
      if (abort.signal.aborted) throw new TransportError('cancelled')
      if (error instanceof TransportError) throw error
      throw new TransportError(error instanceof TypeError || signal.aborted ? 'network' : 'storage')
    } finally {
      active.delete(fileId)
    }
  }
  return {
    progress,
    async execute(args: FileOperation) {
      if (!files) throw new TransportError('unsupported_host')
      switch (args.action) {
        case 'avatar':
          return avatar(args)
        case 'avatarText': {
          if (!files.avatarPart) throw new TransportError('unsupported_host')
          const file = await files.avatarPart(checkKey(args.fileId))
          if (file.size !== args.sizeBytes || file.size > 256 * 1024) throw new TransportError('invalid_size')
          try {
            return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
          } catch {
            throw new TransportError('invalid_avatar')
          }
        }
        case 'download':
          return download(args)
        case 'cancel':
          active.get(args.fileId)?.abort()
          return null
        case 'commit':
          return files.commit(args.fileId, args.source, args.staged, args.sizeBytes, args.contentType)
        case 'preview': {
          const id = checkKey(args.fileId), source = checkKey(args.source)
          const type = args.contentType ?? 'application/octet-stream'
          if (files.preview) return files.preview(id, source, args.sizeBytes, type)
          const blob = await files.staged(source, type)
          if (blob.size !== args.sizeBytes) throw new TransportError('size_mismatch')
          try {
            await files.write(id, blob.stream(), new AbortController().signal)
            return await files.commit(id, id, false, args.sizeBytes, type)
          } catch (error) {
            await files.discard(id, false).catch(() => {})
            throw error
          }
        }
        case 'discard':
          return files.discard(args.fileId, args.staged)
        case 'stage':
          return files.stage(args.fileId, args.source, args.limit)
        case 'sweep':
          return files.sweep?.(args.uploads, args.cached)
        case 'stat':
          return files.stat(args.items, args.open)
        case 'remove':
          return files.remove(args.ids)
        case 'release':
          return files.release?.(args.fileId)
        default:
          throw new Error('unsupported_host')
      }
    },
    close: () => {
      for (const abort of active.values()) abort.abort()
      files?.close?.()
    },
  }
}
