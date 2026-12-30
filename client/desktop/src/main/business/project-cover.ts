import { isIP } from "node:net"
import { AuthFailure } from "../../shared/auth.ts"

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const loopback = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host.startsWith("127.") || host === "[::1]"
const limit = 1024 * 1024
function invalid(): never {
  throw new AuthFailure("invalid_avatar", "项目封面不可用")
}

// 来源只能取自 Main 已授权列表。对象存储允许一级桶前缀；回环部署和旧路径仅限同源。
export async function readProjectCover(
  serverUrl: string,
  projectId: string,
  avatar: string,
  signal: AbortSignal,
): Promise<Buffer> {
  const base = new URL(serverUrl)
  const url = new URL(avatar, base)
  const same = url.origin === base.origin
  const local =
    same && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  const path = /^\/(?:[a-zA-Z0-9_.-]+\/)?avatars\/projects\/([a-f0-9-]+)\/([a-f0-9-]+)\.webp$/.exec(
    url.pathname,
  )
  const legacy = same && /^\/assets\/avatars\/projects\/[a-zA-Z0-9_-]+\.webp$/.test(url.pathname)
  if (
    !uuid.test(projectId) ||
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    /[\\?#\s]/.test(avatar) ||
    avatar.startsWith("//") ||
    /(?:^|\/)\.{1,2}(?:\/|$)|%/i.test(avatar) ||
    (!same &&
      (loopback(base.hostname) ||
        loopback(url.hostname) ||
        isIP(url.hostname) ||
        url.hostname.startsWith("[") ||
        !url.hostname.includes("."))) ||
    (!legacy && (path?.[1] !== projectId || !uuid.test(path[2])))
  )
    invalid()
  const stop = AbortSignal.any([signal, AbortSignal.timeout(20000)])
  stop.throwIfAborted()
  const res = await fetch(url, {
    signal: stop,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  })
  if (
    res.status !== 200 ||
    !res.body ||
    Number(res.headers.get("content-length")) > limit ||
    res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "image/webp"
  ) {
    await res.body?.cancel()
    invalid()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body) {
    stop.throwIfAborted()
    size += chunk.byteLength
    if (size > limit) invalid()
    chunks.push(chunk)
  }
  stop.throwIfAborted()
  const bytes = Buffer.concat(chunks, size)
  if (
    size < 20 ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.readUInt32LE(4) + 8 !== size ||
    !/^WEBPVP8[ LX]$/.test(bytes.toString("latin1", 8, 16))
  )
    invalid()
  return bytes
}
