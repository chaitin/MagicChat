import { it, expect, vi, afterEach } from "vitest"
import { prepareSticker } from "./sticker-image-processing"
import { uploadNeedsConfirmation } from "./sticker-actions"

// 构造含动画标记的最小容器，模拟浏览器解码成功，检查不会进入单帧 Canvas 分支。
function animation(size: number) {
  const bytes = new Uint8Array(size)
  const data = new DataView(bytes.buffer)
  bytes.set([82, 73, 70, 70], 0)
  bytes.set([87, 69, 66, 80, 86, 80, 56, 88], 8)
  data.setUint32(4, size - 8, true)
  data.setUint32(16, size - 20, true)
  bytes[20] = 2
  return new Blob([bytes], { type: "image/webp" })
}
afterEach(() => vi.unstubAllGlobals())

it("在浏览器解码前拦截超大 JPEG、WebP 画布和压缩帧", async () => {
  const open = vi.fn()
  vi.stubGlobal("URL", { createObjectURL: open, revokeObjectURL: vi.fn() })
  const jpeg = new Uint8Array([
    255, 216, 255, 224, 0, 4, 0, 0, 255, 194, 0, 8, 8, 0x20, 0, 0x20, 0, 1,
  ])
  const webp = (tag: string, payload: number[]) => {
    const data = new Uint8Array(20 + payload.length)
    data.set([82, 73, 70, 70, data.length - 8, 0, 0, 0, 87, 69, 66, 80])
    data.set(
      [...tag].map((ch) => ch.charCodeAt(0)),
      12
    )
    data[16] = payload.length
    data.set(payload, 20)
    return data
  }
  for (const bytes of [
    jpeg,
    webp("VP8X", [0, 0, 0, 0, 255, 31, 0, 255, 31, 0]),
    webp("VP8L", [47, 255, 255, 255, 15]),
    webp("VP8 ", [0, 0, 0, 157, 1, 42, 0, 32, 0, 32]),
  ]) {
    await expect(prepareSticker(new Blob([bytes]))).rejects.toThrow("像素过大")
  }
  expect(open).not.toHaveBeenCalled()
})

it("服务端结果不确定时不依赖错误码白名单，明确未发出或校验未通过时允许修正", () => {
  expect(
    uploadNeedsConfirmation({
      code: "new_transport_error",
      outcome: "unknown",
      retryable: false,
    })
  ).toBe(true)
  expect(
    uploadNeedsConfirmation({
      code: "network",
      outcome: "not_started",
      retryable: true,
    })
  ).toBe(false)
  expect(
    uploadNeedsConfirmation({
      code: "invalid_request",
      outcome: "unknown",
      category: "validation",
      retryable: false,
    })
  ).toBe(false)
})

it("动态 WebP 在大小边界原样保留，超限不能用第一帧代替", async () => {
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:preview",
    revokeObjectURL: vi.fn(),
  })
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 512
      naturalHeight = 256
      async decode() {}
    }
  )
  const original = animation(512 * 1024)
  const result = await prepareSticker(original)
  expect(await result.arrayBuffer()).toEqual(await original.arrayBuffer())
  await expect(prepareSticker(animation(512 * 1024 + 1))).rejects.toThrow(
    "动态 WebP"
  )
})

it("不把 GIF 或动态 PNG 悄悄变成静态图", async () => {
  await expect(prepareSticker(new Blob(["GIF89a"]))).rejects.toThrow("动图")
  const bytes = new Uint8Array(24)
  bytes.set([137, 80, 78, 71])
  bytes.set([97, 99, 84, 76], 12)
  await expect(prepareSticker(new Blob([bytes]))).rejects.toThrow("动态 PNG")
})
