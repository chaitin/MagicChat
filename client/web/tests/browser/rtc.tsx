import type {} from "../../../desktop/src/renderer/global"
import "../../src/index.css"
// Test entry only: host launcher and authenticated HTTP API.
// The meeting site owns its page, controller and browser media.
// Serve with Vite against TestRTCBrowserFixture; never imported by the app.
import { createRoot } from "react-dom/client"
import {
  RTCButtons,
  RTCProvider,
  RTCSettingsButton,
} from "../../src/features/rtc/rtc-provider"
import type { MeetingLaunchRequest } from "../../../shared/meeting-page"

const device = crypto.randomUUID()
const params = new URLSearchParams(location.search)
const CallProvider =
  params.get("client") === "desktop"
    ? (await import("../../../desktop/src/renderer/features/rtc/rtc-provider"))
        .RTCProvider
    : RTCProvider
const CallButtons =
  params.get("client") === "desktop"
    ? (await import("../../../desktop/src/renderer/features/rtc/rtc-provider"))
        .RTCButtons
    : RTCButtons
const CallSettingsButton =
  params.get("client") === "desktop"
    ? (await import("../../../desktop/src/renderer/features/rtc/rtc-provider"))
        .RTCSettingsButton
    : RTCSettingsButton
const data = await fetch(
  `/__rtc-test/bootstrap?user=${params.get("user") ?? "alice"}`
).then((r) => r.json())
const request: MeetingLaunchRequest = async <T,>(
  path: string,
  method = "GET",
  body?: Record<string, unknown>,
  key?: string
): Promise<T> => {
  const response = await fetch(`/api/client${path}`, {
    method,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-RTC-Device-ID": device,
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const payload = await response.json()
  if (method !== "GET")
    document.documentElement.dataset.rtcMutation = String(
      Number(document.documentElement.dataset.rtcMutation ?? 0) + 1
    )
  if (!response.ok || !payload.success)
    throw Object.assign(
      new Error(payload.error?.message ?? "RTC request failed"),
      { code: payload.error?.code }
    )
  if (method === "GET" && /^\/rtc\/sessions\/[^/?]+$/.test(path)) {
    document.documentElement.dataset.rtcSessionId = payload.data.id
    document.documentElement.dataset.rtcSnapshot = String(
      Number(document.documentElement.dataset.rtcSnapshot ?? 0) + 1
    )
  }
  return payload.data as T
}
createRoot(document.getElementById("root")!).render(
  <CallProvider
    request={request}
    targetId="rtc-test-account"
  >
    <h1>{data.name}</h1>
    <section aria-label="私聊">
      <h2>私聊</h2>
      <CallButtons conversationId={data.directId} type="direct" />
    </section>
    <section aria-label="群聊">
      <h2>群聊</h2>
      <CallButtons conversationId={data.groupId} type="group" />
    </section>
    <CallSettingsButton />
  </CallProvider>
)
