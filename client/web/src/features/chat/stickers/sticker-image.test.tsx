import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { Client } from "@sdk"
import { StickerImage } from "./sticker-image"
import { readAttachmentBlob } from "@/sdk/read-attachment-blob"

const client = vi.hoisted(() => ({ stickers: { acquireImage: vi.fn() } }))
vi.mock("@/sdk/context", () => ({ useSdk: () => ({ client }) }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it("可见时才加载；离屏归还迟到的句柄，重新可见时使用新文件", async () => {
  let visible: (value: boolean) => void = () => {}
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      node!: Element
      constructor(
        cb: (entries: { target: Element; isIntersecting: boolean }[]) => void
      ) {
        visible = (value) => cb([{ target: this.node, isIntersecting: value }])
      }
      observe(node: Element) {
        this.node = node
      }
      unobserve() {}
      disconnect() {}
    }
  )
  const releaseOld = vi.fn(),
    releaseNew = vi.fn()
  let resolve!: (held: { localUri: string; release: () => void }) => void
  const held = new Promise((r) => {
    resolve = r
  })
  client.stickers.acquireImage
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce({ localUri: "blob:second", release: releaseNew })
  const view = render(<StickerImage stickerId="builtin:0002" />)
  expect(client.stickers.acquireImage).not.toHaveBeenCalled()
  act(() => {
    visible(true)
    visible(false)
  })
  resolve({ localUri: "blob:first", release: releaseOld })
  await waitFor(() => expect(releaseOld).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole("img")).toBeNull()
  act(() => visible(true))
  expect(await screen.findByRole("img")).toHaveAttribute("src", "blob:second")
  view.unmount()
  await waitFor(() => expect(releaseNew).toHaveBeenCalledTimes(1))
})

it("共享可见性观察器，解码出错只失效当前图片，重试读取新副本", async () => {
  const nodes = new Set<Element>()
  let visible!: () => void
  const disconnected = vi.fn()
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        cb: (entries: { target: Element; isIntersecting: boolean }[]) => void
      ) {
        visible = () =>
          cb([...nodes].map((target) => ({ target, isIntersecting: true })))
      }
      observe(el: Element) {
        nodes.add(el)
      }
      unobserve(el: Element) {
        nodes.delete(el)
      }
      disconnect = disconnected
    }
  )
  const broken = vi.fn(async () => {}),
    other = vi.fn(async () => {})
  client.stickers.acquireImage
    .mockResolvedValueOnce({ localUri: "blob:broken", release: broken })
    .mockResolvedValueOnce({ localUri: "blob:other", release: other })
    .mockResolvedValueOnce({
      localUri: "blob:fixed",
      release: vi.fn(async () => {}),
    })
  const view = render(
    <>
      <StickerImage stickerId="builtin:0001" name="第一张" />
      <StickerImage stickerId="builtin:0002" name="第二张" />
    </>
  )
  act(() => visible())
  fireEvent.error(await screen.findByAltText("第一张"))
  expect(broken).toHaveBeenCalledWith({ invalid: true })
  expect(other).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "重新加载表情" }))
  act(() => visible())
  expect(await screen.findByAltText("第一张")).toHaveAttribute(
    "src",
    "blob:fixed"
  )
  expect(screen.getByAltText("第二张")).toHaveAttribute("src", "blob:other")
  view.unmount()
  expect(nodes.size).toBe(0)
  expect(disconnected).toHaveBeenCalledTimes(1)
})

it("从聊天图片制作表情只允许本地副本，即使取图失败也释放附件", async () => {
  const release = vi.fn(),
    signal = new AbortController().signal
  const fetchLocal = vi.fn().mockRejectedValue(new Error("已过期"))
  vi.stubGlobal("fetch", fetchLocal)
  const acquire = vi
    .fn()
    .mockResolvedValueOnce({ localUri: "blob:attachment", release })
    .mockResolvedValueOnce({ localUri: "/remote.webp", release })
  const sdk = { attachments: { acquire } } as unknown as Client
  await expect(readAttachmentBlob(sdk, "file", signal)).rejects.toThrow(
    "已过期"
  )
  await expect(readAttachmentBlob(sdk, "file", signal)).rejects.toThrow(
    "invalid_source"
  )
  expect(fetchLocal).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(2)
})
