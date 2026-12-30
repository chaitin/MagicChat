import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { Client } from "@sdk"
import { StickerPicker } from "./sticker-picker"
import { StickerUploadDialog } from "./sticker-upload-dialog"

const stickers = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}),
  remove: vi.fn(async () => ({ syncPending: false })),
  watch: vi.fn((publish) => {
    const favorite = {
      id: "builtin:0002",
      name: "二",
      url: "/2.webp",
      thumbnailUrl: "/thumb/2.webp",
    }
    publish({
      initialized: true,
      items: [favorite],
      builtinItems: [
        {
          id: "builtin:0001",
          name: "一",
          url: "/1.webp",
          thumbnailUrl: "/thumb/1.webp",
        },
        favorite,
      ],
    })
    return () => {}
  }),
  acquireImage: vi.fn(async (id) => ({
    localUri: "blob:" + id,
    release: async () => {},
  })),
}))
vi.mock("@/sdk/context", () => {
  const client = { stickers }
  return { useSdk: () => ({ client }) }
})
vi.mock("./sticker-image-processing", () => ({
  prepareSticker: async (file: File) => file,
}))
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("动图和收藏表情点击即收起，上一条仍待受理时可重新打开并发送", async () => {
  let accept!: () => void
  const pending = new Promise<null>((resolve) => {
    accept = () => resolve(null)
  })
  const send = vi.fn(() => pending)
  render(
    <StickerPicker onSendSticker={send} disabled={false} onSelect={vi.fn()}>
      <button>表情</button>
    </StickerPicker>
  )
  const trigger = screen.getByRole("button", { name: "表情" })
  fireEvent.click(trigger)
  const tab = await screen.findByRole("tab", { name: "动图表情" })
  fireEvent.mouseDown(tab, { button: 0 })
  const first = await screen.findByRole("button", { name: "发送表情：一" })
  await waitFor(() => expect(first).toBeEnabled())
  fireEvent.click(first)
  expect(trigger).toHaveAttribute("aria-expanded", "false")
  expect(send).toHaveBeenCalledWith("builtin:0001")

  fireEvent.click(trigger)
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "我的收藏" }), {
    button: 0,
  })
  const second = await screen.findByRole("button", { name: "发送表情：二" })
  await waitFor(() => expect(second).toBeEnabled())
  fireEvent.click(second)
  expect(trigger).toHaveAttribute("aria-expanded", "false")
  expect(send.mock.calls).toEqual([["builtin:0001"], ["builtin:0002"]])
  accept()
})

it("已有收藏时，添加表情按钮仍排在第一格", async () => {
  render(
    <StickerPicker onSendSticker={vi.fn()} disabled={false} onSelect={vi.fn()}>
      <button>表情</button>
    </StickerPicker>
  )
  fireEvent.click(screen.getByRole("button", { name: "表情" }))
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "我的收藏" }), {
    button: 0,
  })
  const panel = within(
    await screen.findByRole("tabpanel", { name: "我的收藏" })
  )
  const favorite = await panel.findByRole("button", { name: "发送表情：二" })
  const buttons = panel.getAllByRole("button")
  expect(buttons).toHaveLength(2)
  expect(buttons[0]).toHaveAccessibleName("添加表情")
  expect(buttons[1]).toBe(favorite)
})

it("只在收藏中右键删除，取消不移除，确认后仅删除一次且不发送", async () => {
  const send = vi.fn()
  render(
    <StickerPicker onSendSticker={send} disabled={false} onSelect={vi.fn()}>
      <button>表情</button>
    </StickerPicker>
  )
  fireEvent.click(screen.getByRole("button", { name: "表情" }))
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "动图表情" }), {
    button: 0,
  })
  const builtin = await screen.findByRole("button", { name: "发送表情：二" })
  fireEvent.contextMenu(builtin)
  expect(screen.queryByRole("menuitem", { name: "删除" })).toBeNull()

  fireEvent.mouseDown(screen.getByRole("tab", { name: "我的收藏" }), {
    button: 0,
  })
  const favorite = await screen.findByRole("button", { name: "发送表情：二" })
  await waitFor(() => expect(favorite).toBeEnabled())
  fireEvent.pointerEnter(favorite, { pointerType: "mouse" })
  expect(screen.queryByRole("button", { name: /移除收藏|删除/ })).toBeNull()

  async function openConfirmation() {
    fireEvent.contextMenu(favorite)
    const item = await screen.findByRole("menuitem", { name: "删除" })
    expect(screen.queryByRole("alertdialog")).toBeNull()
    fireEvent.click(item)
    const dialog = await screen.findByRole("alertdialog")
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus()
    expect(dialog).toHaveTextContent("「二」")
    expect(stickers.remove).not.toHaveBeenCalled()
    return within(dialog)
  }

  const first = await openConfirmation()
  fireEvent.click(first.getByRole("button", { name: "取消" }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(favorite).toBeInTheDocument()
  const second = await openConfirmation()
  fireEvent.click(second.getByRole("button", { name: "删除" }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(stickers.remove).toHaveBeenCalledExactlyOnceWith("builtin:0002")
  expect(send).not.toHaveBeenCalled()
})

it("快速划过不请求动图，滚动取消预览，不接收迟到的动图", async () => {
  let deliver!: (held: {
    localUri: string
    release: () => Promise<void>
  }) => void
  const late = new Promise<{ localUri: string; release: () => Promise<void> }>(
    (resolve) => {
      deliver = resolve
    }
  )
  const release = vi.fn(async () => {})
  render(
    <StickerPicker onSendSticker={vi.fn()} disabled={false} onSelect={vi.fn()}>
      <button>表情</button>
    </StickerPicker>
  )
  fireEvent.click(screen.getByRole("button", { name: "表情" }))
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "动图表情" }), {
    button: 0,
  })
  const first = await screen.findByRole("button", { name: "发送表情：一" })
  await waitFor(() => expect(first).toBeEnabled())
  expect(stickers.acquireImage).toHaveBeenCalledWith("builtin:0001", {
    variant: "thumbnail",
  })
  stickers.acquireImage.mockImplementationOnce(() => late)
  vi.useFakeTimers()
  fireEvent.pointerEnter(first, { pointerType: "mouse" })
  act(() => vi.advanceTimersByTime(99))
  fireEvent.pointerLeave(first)
  act(() => vi.advanceTimersByTime(1))
  expect(stickers.acquireImage).toHaveBeenCalledTimes(2)
  fireEvent.pointerEnter(first, { pointerType: "mouse" })
  act(() => vi.advanceTimersByTime(100))
  expect(stickers.acquireImage).toHaveBeenLastCalledWith("builtin:0001", {
    variant: "original",
  })
  const viewport = first.closest('[data-slot="scroll-area-viewport"]')!
  fireEvent.scroll(viewport)
  await act(async () => {
    deliver({ localUri: "blob:late", release })
    await late
  })
  expect(release).toHaveBeenCalledTimes(1)
  expect(first.querySelector('img[src="blob:late"]')).toBeNull()
})

it("上传未返回时可立即停止等待，迟到的回执不再关闭窗口或重新上传", async () => {
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:preview",
    revokeObjectURL: vi.fn(),
  })
  let finish!: () => void
  const pending = new Promise<{ syncPending: boolean }>((resolve) => {
    finish = () => resolve({ syncPending: false })
  })
  const upload = vi
    .fn<(input: unknown, options: { signal: AbortSignal }) => typeof pending>()
    .mockReturnValue(pending)
  const client = { stickers: { upload } } as unknown as Client
  const close = vi.fn()
  render(
    <StickerUploadDialog
      source={new File(["webp"], "x.webp")}
      client={client}
      onClose={close}
    />
  )
  await screen.findByAltText("表情预览")
  fireEvent.change(screen.getByLabelText("表情名称"), {
    target: { value: "收到" },
  })
  fireEvent.click(screen.getByRole("button", { name: "添加" }))
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  expect(upload.mock.calls[0][1].signal.aborted).toBe(true)
  expect(close).toHaveBeenCalledTimes(1)
  await act(async () => {
    finish()
    await pending
  })
  expect(close).toHaveBeenCalledTimes(1)
  expect(upload).toHaveBeenCalledTimes(1)
})
