import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WebRTC } from "./web-rtc"
vi.mock("@/lib/integration-context", () => ({ useIntegrations: () => null }))
vi.mock("./rtc-provider", () => ({ RTCProvider: ({ sdk, children }: { sdk: unknown; children: React.ReactNode }) => {
  expect(sdk).toBeNull()
  return children
} }))
afterEach(cleanup)
it("keeps the authenticated shell visible while the background SDK is starting", () => {
  render(<WebRTC><div>Authenticated chat</div></WebRTC>)
  expect(screen.getByText('Authenticated chat')).toBeVisible()
})
