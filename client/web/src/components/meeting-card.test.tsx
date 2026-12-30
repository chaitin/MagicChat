import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MessageCard } from "./message-card"
import { MeetingLaunchContext } from "@/features/rtc/rtc-launch-context"
import { normalizeClientMessageBody } from "@/lib/client-api/message-normalizers"

const rtc = {
  session_id: "11111111-1111-4111-8111-111111111111",
  purpose: "session_ended",
  version: 2,
  kind: "meeting" as const,
  media_mode: "video" as const,
  duration_seconds: 125,
}
const card = {
  type: "card" as const,
  title: "视频会议",
  description: "会议结束",
  url: `/meetings/${rtc.session_id}`,
  rtc,
}
afterEach(cleanup)

it("reads meeting cards with authorized navigation", () => {
  const raw = card
  const before = structuredClone(raw)
  const body = normalizeClientMessageBody(raw)
  expect(body).toEqual(card)
  expect(raw).toEqual(before)
  if (body.type !== "card") throw new Error("expected card")
  const open = vi.fn()
  render(
    <MeetingLaunchContext.Provider
      value={{
        enabled: true,
        url: "https://meet.example",
        open,
        reportError: vi.fn(),
      }}
    >
      <MessageCard card={body} />
    </MeetingLaunchContext.Provider>
  )
  expect(screen.getByText("通话时长 02:05")).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "视频会议，查看记录" }))
  expect(open).toHaveBeenCalledWith(`/meetings/${rtc.session_id}`, undefined)
})

it("keeps non-interactive meeting previews from opening the meeting", () => {
  const open = vi.fn()
  render(
    <MeetingLaunchContext.Provider
      value={{
        enabled: true,
        url: "https://meet.example",
        open,
        reportError: vi.fn(),
      }}
    >
      <MessageCard card={card} interactive={false} />
    </MeetingLaunchContext.Provider>
  )
  fireEvent.click(screen.getByRole("button", { name: "视频会议" }))
  expect(open).not.toHaveBeenCalled()
})

it("text with RTC metadata stays ordinary text", () => {
  const raw = { type: "text" as const, content: "会议", rtc }
  expect(normalizeClientMessageBody(raw)).toEqual({
    type: "text",
    content: "会议",
  })
})
