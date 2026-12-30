import { BrowserWindow, nativeImage, type NativeImage } from "electron"
import { AuthFailure } from "../shared/auth"
import { chatBytes, chatEdge } from "../../../shared/sticker-image-processing"

const supportedTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/avif",
])
const maxPixels = 25_000_000
const maxPngUrlLength = 64 * 1024 * 1024

export async function decodePreviewImage(bytes: Buffer, contentType: string): Promise<NativeImage> {
  const direct = nativeImage.createFromBuffer(bytes)
  if (!direct.isEmpty()) return direct
  if (!supportedTypes.has(contentType)) {
    throw new AuthFailure("unsupported_media_copy", "无法复制此图片格式")
  }
  const png = await renderImage(bytes, contentType, false)
  const image = nativeImage.createFromDataURL(png)
  if (image.isEmpty()) throw new AuthFailure("unsupported_media_copy", "无法复制此图片格式")
  return image
}

// 从旧待发副本转换时也只在无 Node 权限的隔离窗口解码，不允许页面替换原消息内容。
export async function encodeRetryImage(bytes: Buffer, contentType: string) {
  const url = await renderImage(bytes, contentType, true)
  return Uint8Array.from(Buffer.from(url.slice("data:image/webp;base64,".length), "base64")).buffer
}

async function renderImage(bytes: Buffer, contentType: string, upload: boolean) {
  const decoder = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  decoder.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  decoder.webContents.on("will-navigate", (event) => event.preventDefault())
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">`
    await decoder.loadURL(`data:text/html,${encodeURIComponent(html)}`)
    const source = `data:${contentType};base64,${bytes.toString("base64")}`
    const script = `(async () => {
      const image = new Image()
      image.src = ${JSON.stringify(source)}
      await image.decode()
      const width = image.naturalWidth
      const height = image.naturalHeight
      if (!width || !height) throw new Error("invalid image")
      if (width * height > ${upload ? 32_000_000 : maxPixels}) return "too_large"
      const canvas = document.createElement("canvas")
      const scale = ${upload} ? Math.min(1, ${chatEdge} / Math.max(width, height)) : 1
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height)
      if (${upload}) {
        for (const quality of [0.92, 0.8, 0.65]) {
          const webp = canvas.toDataURL("image/webp", quality)
          if (webp.startsWith("data:image/webp;base64,") && atob(webp.split(",")[1]).length <= ${chatBytes}) return webp
        }
        return "too_large"
      }
      const png = canvas.toDataURL("image/png")
      return png.length > ${maxPngUrlLength} ? "too_large" : png
    })()`
    const result: unknown = await Promise.race([
      decoder.webContents.executeJavaScript(script, true),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AuthFailure("media_copy_timeout", "图片转换超时")),
          15_000,
        )
      }),
    ])
    if (result === "too_large") throw new AuthFailure("media_too_large", "图片过大，无法复制")
    const prefix = upload ? "data:image/webp;base64," : "data:image/png;base64,"
    if (typeof result !== "string" || !result.startsWith(prefix)) {
      throw new AuthFailure("unsupported_media_copy", "无法复制此图片格式")
    }
    return result
  } catch (error) {
    if (upload) throw new AuthFailure("invalid_image", "旧图片转换失败，请另存原件后重新选择")
    if (error instanceof AuthFailure) throw error
    throw new AuthFailure("unsupported_media_copy", "无法复制此图片格式")
  } finally {
    if (timer) clearTimeout(timer)
    decoder.destroy()
  }
}
