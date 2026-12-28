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
function inspect(bytes: Uint8Array) {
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
    checkDimensions(view.getUint32(16), view.getUint32(20))
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    checkJpeg(view)
  } else {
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

export async function prepareSticker(source: Blob): Promise<Blob> {
  if (!source.size || source.size > 16 * 1024 * 1024)
    throw Error("请选择不超过 16 MiB 的原图")
  const { webp, animated } = inspect(new Uint8Array(await source.arrayBuffer()))
  const original = webp ? source.slice(0, source.size, "image/webp") : source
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
    const scale = Math.min(1, maxEdge / Math.max(w, h))
    if (webp && scale === 1 && source.size <= maxBytes) return original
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
      if (blob.size > 0 && blob.size <= maxBytes) return blob
    }
    throw Error("压缩后仍超过 512 KiB，请换一张图片")
  } finally {
    URL.revokeObjectURL(url)
  }
}
