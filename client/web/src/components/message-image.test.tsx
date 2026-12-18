import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { MessageImage } from "@/components/message-image"

const { acquireMock } = vi.hoisted(() => ({
  acquireMock: vi.fn(),
}))

vi.mock("@/sdk/context", () => {
  const client = { attachments: { acquire: acquireMock } }
  return { useSdk: () => ({ client }) }
})

describe("MessageImage", () => {
  beforeEach(() => {
    acquireMock.mockResolvedValue({localUri: "https://example.com/image.png", release: vi.fn()})
  })

  it("allows the native preview context menu without bubbling to message actions", async () => {
    const onContextMenu = vi.fn()

    render(
      <div onContextMenu={onContextMenu}>
        <MessageImage image={{ fileId: "file-1", type: "image" }} />
      </div>
    )

    fireEvent.click(await screen.findByRole("button", { name: "预览图片" }))
    const previewImage = await screen.findByRole("img", {
      name: "图片消息预览",
    })

    const contextMenuAllowed = fireEvent.contextMenu(previewImage)

    expect(contextMenuAllowed).toBe(true)
    expect(onContextMenu).not.toHaveBeenCalled()
  })

  it("consumes the preview wheel gesture while zooming", async () => {
    render(<MessageImage image={{ fileId: "file-1", type: "image" }} />)

    fireEvent.click(await screen.findByRole("button", { name: "预览图片" }))
    const previewImage = await screen.findByRole("img", {
      name: "图片消息预览",
    })
    const previewArea = previewImage.parentElement as HTMLDivElement

    const wheelNotCanceled = fireEvent.wheel(previewArea, { deltaY: -1 })

    expect(wheelNotCanceled).toBe(false)
  })
})
