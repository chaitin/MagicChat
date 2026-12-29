const maxBytes = 512 * 1024
const maxEdge = 512
const animationBudget = 32 * 1024 * 1024
const readError = "图片读取失败，请换一张图片"
const animationError = "动态 WebP 需在 512 KiB 以内，宽高不能超过 512 像素"

function checkDimensions(width: number, height: number) {
  if (!width || !height) throw Error(readError)
  if (width * height > 32_000_000) throw Error("图片像素过大，请先缩小图片")
}

// JPEG 的尺寸在 SOF 段；按段长度跳过 EXIF 等内容，不扫描压缩数据。
function checkJpeg(view: DataView) {
  let p = 2
  while (p + 3 < view.byteLength && view.getUint8(p) === 0xff) {
    while (p < view.byteLength && view.getUint8(p) === 0xff) p++
    if (p + 3 > view.byteLength) break
    const marker = view.getUint8(p++)
    if (marker === 0xda || marker === 0xd9) break
    const size = view.getUint16(p)
    if (size < 2 || p + size > view.byteLength) break
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      if (size < 8) break
      checkDimensions(view.getUint16(p + 5), view.getUint16(p + 3))
      return
    }
    p += size
  }
  throw Error(readError)
}

// 通过分块区分 WebP 动图与普通图片，避免走 Canvas 后只剩首帧。
function inspect(bytes: Uint8Array, mode: "chat" | "sticker" | "stickerWithGif" = "sticker") {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  const le24 = (at: number) =>
    bytes[at] + 256 * bytes[at + 1] + 65536 * bytes[at + 2]
  if (tag(0) === "RIFF" && tag(8) === "WEBP") {
    let animated = false,
      pixels = 0,
      width = 0,
      height = 0
    for (let p = 12; p + 8 <= bytes.length;) {
      const n = view.getUint32(p + 4, true)
      if (p + 8 + n > bytes.length) throw Error(readError)
      const kind = tag(p)
      if (kind === "VP8X") {
        if (n < 10) throw Error(readError)
        width = le24(p + 12) + 1
        height = le24(p + 15) + 1
        checkDimensions(width, height)
        animated = Boolean(bytes[p + 8] & 2)
      } else if (kind === "VP8 " || kind === "VP8L") {
        const lossless = kind === "VP8L"
        if (n < (lossless ? 5 : 10)) throw Error(readError)
        const bits = view.getUint32(p + (lossless ? 9 : 14), true)
        width = (bits & 0x3fff) + Number(lossless)
        height = ((bits >>> (lossless ? 14 : 16)) & 0x3fff) + Number(lossless)
        checkDimensions(width, height)
      } else if (kind === "ANMF") {
        if (n < 16) throw Error(readError)
        animated = true
        const frameWidth = le24(p + 14) + 1,
          frameHeight = le24(p + 17) + 1
        if (frameWidth > width || frameHeight > height) throw Error(readError)
        pixels += frameWidth * frameHeight
        if (pixels > animationBudget)
          throw Error("动画帧像素总量过大，请减少帧数或缩小尺寸")
      }
      p += 8 + n + (n % 2)
    }
    checkDimensions(width, height)
    if (
      animated &&
      mode !== "chat" &&
      (bytes.length > maxBytes || Math.max(width, height) > maxEdge)
    )
      throw Error(animationError)
    return { webp: true, animated, width, height }
  }
  if (bytes[0] === 137 && tag(1).startsWith("PNG")) {
    for (let p = 8; p + 12 <= bytes.length; p += 12 + view.getUint32(p)) {
      if (tag(p + 4) === "acTL")
        throw Error("暂不支持动态 PNG，请先转换为动态 WebP")
      if (tag(p + 4) === "IDAT") break
    }
    if (bytes.length < 24 || tag(12) !== "IHDR") throw Error(readError)
    const width = view.getUint32(16),
      height = view.getUint32(20)
    checkDimensions(width, height)
    return { webp: false, animated: false, width, height }
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    checkJpeg(view)
  } else {
    if (mode === "stickerWithGif") throw Error("请选择 JPG、静态 PNG、GIF 或 WebP 图片")
    throw Error("请选择 JPG、静态 PNG 或 WebP 图片，动图请先转为 WebP")
  }
  return { webp: false, animated: false }
}

// 桌面主进程只接收已经处理好的成品，不能依赖渲染端的校验。
export function validateStickerUpload(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > maxBytes) throw Error("表情文件不能超过 512 KiB")
  const image = inspect(bytes)
  if (!image.webp || !image.width || !image.height || Math.max(image.width, image.height) > maxEdge)
    throw Error("请选择宽高不超过 512 像素的 WebP 表情")
}

export const chatEdge = 1920
export const chatBytes = 5 * 1024 * 1024
export const chatImageSourceLimit = 20 * 1024 * 1024

export function needsChatImageConversion(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > chatImageSourceLimit)
    throw Error("请选择不超过 20 MiB 的原图")
  const { width, height, animated } = inspect(bytes, "chat")
  const convert =
    !width ||
    !height ||
    Math.max(width, height) > chatEdge ||
    bytes.length > chatBytes
  if (convert && animated)
    throw Error(
      "动态 WebP 宽高不能超过 1920 像素，大小不能超过 5 MiB，请改用文件发送",
    )
  return convert
}

export async function prepareChatImage(bytes: ArrayBuffer) {
  const convert = needsChatImageConversion(new Uint8Array(bytes))
  const source = new Blob([bytes])
  const output = await encode(source, chatEdge, chatBytes, !convert)
  // 合规原图只解码验证，不重新导入，也不把动图转成首帧。
  return output === source ? null : output
}

export type GifStickerOptions = {
  width: number
  height: number
  maxEdge: number
  maxBytes: number
  animationBudget: number
}

// 只有提供逐帧转换器的表情选择器才能接收 GIF，不放宽聊天图片和成品校验。
export async function prepareSticker(
  source: Blob,
  convertGif?: (data: ArrayBuffer, options: GifStickerOptions) => Promise<Blob>,
): Promise<Blob> {
  if (!source.size || source.size > 16 * 1024 * 1024)
    throw Error("请选择不超过 16 MiB 的原图")
  const data = await source.arrayBuffer()
  const bytes = new Uint8Array(data)
  const signature = String.fromCharCode(...bytes.subarray(0, 6))
  if (convertGif && (signature === "GIF87a" || signature === "GIF89a")) {
    if (bytes.length < 13) throw Error("无法读取 GIF 动图，请检查文件是否完整")
    const view = new DataView(data)
    const width = view.getUint16(6, true),
      height = view.getUint16(8, true)
    checkDimensions(width, height)
    const result = await convertGif(data, { width, height, maxEdge, maxBytes, animationBudget })
    validateStickerUpload(new Uint8Array(await result.arrayBuffer()))
    return result
  }
  const { webp, animated } = inspect(bytes, convertGif ? "stickerWithGif" : "sticker")
  const original = webp ? source.slice(0, source.size, "image/webp") : source
  return encode(original, maxEdge, maxBytes, webp, animated)
}

async function encode(
  original: Blob,
  edge: number,
  limit: number,
  keep: boolean,
  animated = false,
) {
  const url = URL.createObjectURL(original)
  try {
    const image = new Image()
    image.src = url
    try {
      await image.decode()
    } catch {
      throw Error(readError)
    }
    const w = image.naturalWidth,
      h = image.naturalHeight
    checkDimensions(w, h)
    const scale = Math.min(1, edge / Math.max(w, h))
    if (keep && scale === 1 && original.size <= limit) return original
    if (animated) throw Error(animationError)
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const context = canvas.getContext("2d")
    if (!context) throw Error(readError)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.92, 0.8, 0.65]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", quality)
      )
      if (blob?.type !== "image/webp")
        throw Error("此浏览器不支持转换为 WebP，请选择合规的 WebP 文件")
      if (blob.size > 0 && blob.size <= limit) return blob
    }
    throw Error(
      limit === chatBytes
        ? "压缩后仍超过 5 MiB，请改用文件发送"
        : "压缩后仍超过 512 KiB，请换一张图片",
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
