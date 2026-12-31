import type { RTCRequestInput } from "../shared/account-data"

const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"
const session = `/rtc/sessions/${uuid}`
function isMeetingPagePath(path: string) {
  if (!new RegExp(`^/rtc/targets(?:/${uuid}/members)?\\?`).test(path)) return false
  const url = new URL(path, "https://rtc.local")
  if (url.hash) return false
  const members = url.pathname.endsWith("/members")
  const allowed = members ? ["offset", "limit"] : ["kind", "keyword", "offset", "limit"]
  for (const key of url.searchParams.keys())
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) return false
  const offset = url.searchParams.get("offset") ?? "0"
  const limit = url.searchParams.get("limit") ?? "20"
  return (
    /^\d+$/.test(offset) &&
    Number(offset) <= 100000 &&
    /^\d+$/.test(limit) &&
    Number(limit) > 0 &&
    Number(limit) <= 50 &&
    (members || ["group", "user"].includes(url.searchParams.get("kind") ?? "")) &&
    (url.searchParams.get("keyword")?.length ?? 0) <= 256
  )
}
const routes = {
  GET: new RegExp(
    `^/rtc/(?:launch|capabilities|preferences|sessions/active(?:\\?offset=\\d+)?|sessions/${uuid}(?:/share-link)?)$`,
  ),
  POST: new RegExp(
    `^(?:/rtc/sessions|${session}/(?:join|takeover|leave|end|invitations|share-link|participants/${uuid}/request-microphone|microphone-request/respond)|/rtc/invitations/${uuid}/(?:accept|reject))$`,
  ),
  PATCH: new RegExp(`^(?:/rtc/preferences|${session}(?:/participants/${uuid}|/share-link)?)$`),
  DELETE: new RegExp(`^${session}/share-link$`),
}

/** Renderer requests stay within the RTC API of the authenticated target. */
export function isRTCRequestAllowed(value: unknown): value is RTCRequestInput {
  if (!value || typeof value !== "object") return false
  const input = value as RTCRequestInput
  return (
    typeof input.deviceId === "string" &&
    /^[a-zA-Z0-9-]{1,160}$/.test(input.deviceId) &&
    (input.ringDeviceId === undefined ||
      (typeof input.ringDeviceId === "string" &&
        new RegExp(`^${uuid}$`).test(input.ringDeviceId))) &&
    typeof input.path === "string" &&
    input.path.length <= 4096 &&
    Object.hasOwn(routes, input.method) &&
    (routes[input.method].test(input.path) ||
      (input.method === "GET" && isMeetingPagePath(input.path))) &&
    (input.key === undefined || (typeof input.key === "string" && input.key.length <= 160))
  )
}
