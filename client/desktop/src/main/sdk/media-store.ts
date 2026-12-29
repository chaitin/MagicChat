import { randomUUID } from "node:crypto"
import { AuthFailure } from "../../shared/auth.ts"
import { Readable } from "node:stream"
import type { desktopResources } from "@magicchat/client-sdk/desktop"
import type { MediaOpen, MediaProgress } from "../../shared/sdk-media.ts"
import { detectImageContentType } from "../message-files/selection-policy.ts"
import { parseRange } from "../local-file-response.ts"
import { gone, type MediaSource, type Asset } from "./media-index.ts"

type Resources = typeof desktopResources
type Handle = Parameters<Resources["openStream"]>[0]
type Audience = "chat" | "preview" | "export"
export type Lease = {
  handle: Handle
  asset: Asset
  mime: string
  signal: AbortSignal
  release: () => void
  token: string
  audience: Audience
}

async function mimeOf(io: Resources, asset: Asset, handle: Handle, signal: AbortSignal) {
  if (asset.item.kind === "file") return "application/octet-stream"
  if (asset.item.kind === "video" && ["video/mp4", "video/webm"].includes(asset.mime))
    return asset.mime
  if (asset.item.kind === "voice" && ["audio/webm", "audio/mp4"].includes(asset.mime))
    return asset.mime
  if (asset.item.kind === "image") {
    if (
      asset.source.type === "avatar" &&
      handle.contentType &&
      [
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "image/avif",
        "image/svg+xml",
      ].includes(handle.contentType)
    )
      return handle.contentType
    const { stream } = await io.openStream(handle, { end: 15, signal })
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk)
    const mime = detectImageContentType(Buffer.concat(chunks))
    if (mime) return mime
  }
  throw gone()
}

// URL 与 IPC 请求键互相独立；不同 Electron Session 使用不同的协议处理器。
export function createMediaStore(io: Resources) {
  const leases = new Map<string, Lease>()
  const requests = new Map<string, AbortController>()
  const downloading = new Set<{ client: MediaSource; fileId: string }>()
  const releasing = new Set<Promise<void>>()
  const requestKey = ({ viewId, targetId, requestId }: Omit<MediaOpen, "key">) =>
    JSON.stringify([targetId, viewId, requestId])
  function release(handle: Handle) {
    const job = handle
      .release()
      .catch(() => {
        console.warn("SDK 资源归还失败")
      })
      .finally(() => releasing.delete(job))
    releasing.add(job)
  }
  async function acquire(
    client: MediaSource,
    asset: Asset,
    input: MediaOpen,
    audience: Audience,
    progress?: (value: MediaProgress) => void,
  ) {
    const key = requestKey(input)
    if (
      !input.requestId ||
      typeof input.requestId !== "string" ||
      input.requestId.length > 96 ||
      requests.has(key) ||
      requests.size >= 160 ||
      asset.controller.signal.aborted
    )
      throw gone()
    const cancel = new AbortController(),
      token = randomUUID()
    const signal = cancel.signal
    const invalidate = () => cancel.abort()
    asset.controller.signal.addEventListener("abort", invalidate, { once: true })
    requests.set(key, cancel)
    const waiter =
      asset.source.type === "remote" ? { client, fileId: asset.source.fileId } : undefined
    if (waiter) downloading.add(waiter)
    let held: Handle | undefined
    const close = () => {
      asset.controller.signal.removeEventListener("abort", invalidate)
      // SDK 的 AbortSignal 只取消等待。最后一个使用者离开时再停共享网络传输。
      if (
        waiter &&
        downloading.delete(waiter) &&
        ![...downloading].some((w) => w.client === client && w.fileId === waiter.fileId)
      ) {
        const job = client.attachments
          .cancel(waiter.fileId)
          .then(
            () => {},
            () => {},
          )
          .finally(() => releasing.delete(job))
        releasing.add(job)
      }
      if (requests.get(key) === cancel) requests.delete(key)
      leases.delete(token)
      if (held) {
        release(held)
        held = undefined
      }
    }
    signal.addEventListener("abort", close, { once: true })
    let stop: (() => void) | undefined
    try {
      const { source } = asset
      if (source.type === "remote" && progress)
        stop = client.attachments.watch(source.fileId, (state) => {
          if (!signal.aborted)
            progress({
              requestId: input.requestId,
              bytes: state.downloadedBytes,
              total: state.sizeBytes,
            })
        })
      let file: Handle | null
      if (source.type === "avatar") {
        file = await client.avatars.acquire(source.kind, source.id, {
          signal,
          ...(audience === "preview" ? { refresh: true } : {}),
        })
        if (!file && audience === "preview")
          throw new AuthFailure("avatar_not_found", "暂无可预览的头像")
      } else {
        try {
          file = await client.attachments.acquire(source, { signal })
        } catch (error) {
          // 快速重开可能加入正在收尾的旧下载。只给仍有效的图片读取一次重新获取机会。
          if (
            source.type !== "remote" ||
            asset.item.kind !== "image" ||
            audience !== "chat" ||
            signal.aborted ||
            (error as { code?: string } | null)?.code !== "cancelled"
          )
            throw error
          file = await client.attachments.acquire(source, { signal })
        }
      }
      if (waiter) downloading.delete(waiter)
      if (!file) throw gone()
      if (signal.aborted) {
        release(file)
        throw gone()
      }
      held = file
      if (
        source.type === "avatar" &&
        audience === "preview" &&
        (!file.sizeBytes || file.sizeBytes > 5 * 1024 * 1024)
      )
        throw gone()
      const mime = await mimeOf(io, asset, file, signal)
      if (signal.aborted) throw gone()
      // 图片消息可能只有文件 ID。缓存完成后用已识别的格式建议另存扩展名。
      if (asset.item.kind === "image" && asset.source.type !== "avatar") asset.mime = mime
      const lease = {
        asset,
        token,
        signal,
        handle: file,
        mime,
        audience,
        release: () => cancel.abort(),
      }
      leases.set(token, lease)
      return lease
    } catch (error) {
      if (waiter) downloading.delete(waiter)
      cancel.abort()
      throw error
    } finally {
      stop?.()
    }
  }
  function lookup(token: string, audience: Audience) {
    const lease = leases.get(token)
    if (!lease || lease.audience !== audience || lease.signal.aborted) throw gone()
    return lease
  }
  async function respond(request: Request, audience: Exclude<Audience, "export">) {
    try {
      const url = new URL(request.url)
      if (
        !["GET", "HEAD"].includes(request.method) ||
        url.protocol !== "jiying-media:" ||
        url.host !== "sdk" ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      )
        throw gone()
      const { handle, signal, mime } = lookup(url.pathname.slice(1), audience)
      if (mime === "application/octet-stream") throw gone()
      const size = handle.sizeBytes
      let range
      try {
        range = parseRange(request.headers.get("Range") ?? undefined, size)
      } catch {
        return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } })
      }
      const headers = new Headers({
        "Cache-Control": "no-store",
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Access-Control-Allow-Origin": "null",
        "Content-Length": String(range ? range.end - range.start + 1 : size),
      })
      if (range) headers.set("Content-Range", "bytes " + range.start + "-" + range.end + "/" + size)
      const status = range ? 206 : 200
      if (request.method === "HEAD") return new Response(null, { status, headers })
      const read = await io.openStream(handle, {
        ...range,
        signal: AbortSignal.any([signal, request.signal]),
      })
      return new Response(Readable.toWeb(read.stream) as ReadableStream<Uint8Array>, {
        status,
        headers,
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  }
  return {
    acquire,
    respond,
    lookup,
    release(input: Omit<MediaOpen, "key">) {
      requests.get(requestKey(input))?.abort()
    },
    async close() {
      for (const request of requests.values()) request.abort()
      await Promise.allSettled(releasing)
    },
  }
}
