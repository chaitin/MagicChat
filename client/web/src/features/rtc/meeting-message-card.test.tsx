import { render, screen, fireEvent, cleanup } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MeetingMessageCard } from "./meeting-message-card"
const host = vi.hoisted(() => ({ open: vi.fn(), enabled: true }))
vi.mock("./rtc-launch-context", () => ({
  useRTCRecordAction: () => (host.enabled ? host.open : undefined),
}))
afterEach(() => {
  cleanup()
  host.enabled = true
  host.open.mockClear()
})
const reference = {
  session_id: "11111111-1111-4111-8111-111111111111",
  purpose: "session_ended",
  version: 2,
  kind: "meeting" as const,
  media_mode: "video" as const,
  duration_seconds: 125,
}
it("opens the meeting through one keyboard-accessible card and shows structured duration", () => {
  render(
    <MeetingMessageCard reference={reference} content="视频会议已结束。" />
  )
  expect(screen.getByText("通话时长 02:05")).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "视频会议，查看记录" }))
  expect(host.open).toHaveBeenCalledOnce()
})
it("keeps history readable with no opening action when the meeting module is disabled", () => {
  host.enabled = false
  render(
    <MeetingMessageCard reference={reference} content="视频会议已结束。" />
  )
  expect(screen.getByRole("button", { name: "视频会议" })).toBeDisabled()
  expect(screen.queryByText("查看记录")).toBeNull()
  expect(screen.getByText("已结束")).toBeInTheDocument()
})
