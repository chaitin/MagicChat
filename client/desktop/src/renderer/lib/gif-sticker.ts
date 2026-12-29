import type { GifStickerOptions } from "../../../../shared/sticker-image-processing"

// ImageDecoder 负责 GIF 的局部更新和帧处置。Canvas 只编码静图，需将各帧的
// 图像块封装进同一份动态 WebP，不能把单帧文件直接拼接或只保留首帧。
const invalid = "无法读取 GIF 动图，请检查文件是否完整"
const unsupported = "当前版本无法转换 GIF，请先转为 WebP 再添加"

function put24(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value
  bytes[offset + 1] = value >>> 8
  bytes[offset + 2] = value >>> 16
}

function chunk(tag: string, size: number) {
  const bytes = new Uint8Array(8 + size + (size & 1))
  bytes.set(new TextEncoder().encode(tag))
  new DataView(bytes.buffer).setUint32(4, size, true)
  return bytes
}

// 仅从 Canvas 生成的静态 WebP 取出 ALPH + VP8 或独立的 VP8 / VP8L。
function frameData(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(buffer, at, 4))
  if (buffer.byteLength < 20 || tag(0) !== "RIFF" || tag(8) !== "WEBP") throw Error(unsupported)
  let alpha = 0
  for (let offset = 12; offset + 8 <= buffer.byteLength; ) {
    const kind = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const end = offset + 8 + size + (size & 1)
    if (end > buffer.byteLength || (alpha && kind !== "VP8 ")) throw Error(unsupported)
    if (kind === "ALPH") alpha = offset
    if (kind === "VP8 " || kind === "VP8L") {
      const start = alpha || offset
      return {
        data: new Uint8Array(buffer, start, end - start),
        transparent: !!alpha || (kind === "VP8L" && !!(view.getUint8(offset + 12) & 16)),
      }
    }
    offset = end
  }
  throw Error(unsupported)
}

async function encodeFrames(
  decoder: ImageDecoder,
  track: ImageTrack,
  canvas: HTMLCanvasElement,
  quality: number,
  maxBytes: number,
  signal: AbortSignal,
) {
  const { width, height } = canvas
  const ctx = canvas.getContext("2d")
  if (!ctx) throw Error(unsupported)
  const header = chunk("VP8X", 10)
  header[8] = 2 // 动画
  put24(header, 12, width - 1)
  put24(header, 15, height - 1)
  const anim = chunk("ANIM", 6)
  // WebP 记录总播放次数（0 为无限），WebCodecs 返回首次播放后的重复次数。
  const repeats = track.repetitionCount
  new DataView(anim.buffer).setUint16(
    12,
    repeats === Infinity ? 0 : Math.min(65535, repeats + 1),
    true,
  )
  const parts = [header, anim]
  let size = 12 + header.length + anim.length
  for (let frameIndex = 0; frameIndex < track.frameCount; frameIndex++) {
    signal.throwIfAborted()
    const { image } = await decoder.decode({ frameIndex })
    let duration: number
    try {
      signal.throwIfAborted()
      duration = Math.round((image.duration ?? 100000) / 1000)
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(image, 0, 0, width, height)
    } finally {
      image.close()
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", quality),
    )
    signal.throwIfAborted()
    if (!blob?.size || blob.type !== "image/webp") throw Error(unsupported)
    if (track.frameCount === 1) return blob.size <= maxBytes ? blob : null
    const { data, transparent } = frameData(await blob.arrayBuffer())
    size += 24 + data.length
    if (size > maxBytes) return null
    if (transparent) header[8] |= 16
    const frame = chunk("ANMF", 16 + data.length)
    put24(frame, 14, width - 1)
    put24(frame, 17, height - 1)
    put24(frame, 20, duration)
    frame[23] = 2 // 每帧已经合成完整画面，透明区域也要覆盖上一帧。
    frame.set(data, 24)
    parts.push(frame)
  }
  const riff = chunk("RIFF", 4)
  new DataView(riff.buffer).setUint32(4, size - 8, true)
  riff.set(new TextEncoder().encode("WEBP"), 8)
  return new Blob([riff, ...parts], { type: "image/webp" })
}

export async function encodeGifSticker(
  data: ArrayBuffer,
  { width, height, maxEdge, maxBytes, animationBudget }: GifStickerOptions,
  signal: AbortSignal,
) {
  if (typeof ImageDecoder === "undefined" || !(await ImageDecoder.isTypeSupported("image/gif")))
    throw Error(unsupported)
  signal.throwIfAborted()
  const decoder = new ImageDecoder({ data, type: "image/gif", preferAnimation: true })
  try {
    await decoder.tracks.ready
    signal.throwIfAborted()
    const track = decoder.tracks.selectedTrack
    // Chromium 也可能把单帧 GIF 标记为 animated，以完整输入的实际帧数为准。
    if (!track?.frameCount) throw Error(invalid)
    const pixels = width * height * track.frameCount
    // 限制源图解码工作量；输出按服务端的累计帧像素预算等比缩放。
    if (track.frameCount > 512 || pixels > 128 * 1024 * 1024)
      throw Error("GIF 动图过大，请缩小尺寸或减少帧数")
    const scale = Math.min(
      1,
      maxEdge / Math.max(width, height),
      Math.sqrt(animationBudget / pixels),
    )
    const canvas = document.createElement("canvas")
    for (const [ratio, quality] of [
      [1, 0.9],
      [0.8, 0.75],
      [0.55, 0.65],
      [0.35, 0.55],
      [0.2, 0.5],
    ]) {
      canvas.width = Math.max(1, Math.floor(width * scale * ratio))
      canvas.height = Math.max(1, Math.floor(height * scale * ratio))
      const blob = await encodeFrames(decoder, track, canvas, quality, maxBytes, signal)
      if (blob) return blob
    }
    throw Error("GIF 动图压缩后仍超过 512 KiB，请缩短动画或减少帧数")
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof DOMException || error instanceof RangeError) throw Error(invalid)
    throw error
  } finally {
    decoder.close()
  }
}
