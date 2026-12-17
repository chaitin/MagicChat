import { render, waitFor } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"

import { MessageVideo } from "@/components/message-video"

const mocks = vi.hoisted(() => ({
  playbackUrl: vi.fn(),
  getState: async () => ({ status: "not_downloaded" }),
}))

vi.mock("@/sdk/context", () => {
  const client = { attachments: mocks }
  return { useSdk: () => ({ client }) }
})

beforeEach(() => vi.clearAllMocks())

it("uses the local preview and removes bottom rounding above a caption", () => {
  const { container } = render(
    <MessageVideo
      roundedBottom={false}
      video={{
        contentType: "video/mp4",
        fileId: "client-video",
        localURL: "blob:local-video",
        name: "demo.mp4",
        sizeBytes: 5,
        type: "video",
      }}
    />
  )

  expect(container.querySelector("video")).toHaveAttribute(
    "src",
    "blob:local-video"
  )
  expect(container.querySelector("video")).toHaveClass("rounded-b-none")
  expect(mocks.playbackUrl).not.toHaveBeenCalled()
})

it("resolves a temporary URL for a confirmed video", async () => {
  mocks.playbackUrl.mockResolvedValue("https://assets.example.test/video-1")
  const { container } = render(
    <MessageVideo
      video={{
        contentType: "video/mp4",
        fileId: "video-1",
        name: "demo.mp4",
        sizeBytes: 5,
        type: "video",
      }}
    />
  )

  await waitFor(() =>
    expect(container.querySelector("video")).toHaveAttribute(
      "src",
      "https://assets.example.test/video-1"
    )
  )
})
