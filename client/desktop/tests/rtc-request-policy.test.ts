import assert from "node:assert/strict"
import test from "node:test"
import { isRTCRequestAllowed } from "../src/main/rtc-request-policy.ts"

const id = "11111111-1111-4111-8111-111111111111"
const base = { targetId: "target", deviceId: "device-1", key: "key" }

test("authenticated RTC IPC permits both microphone consent endpoints", () => {
  for (const path of [
    `/rtc/sessions/${id}/participants/${id}/request-microphone`,
    `/rtc/sessions/${id}/microphone-request/respond`,
  ]) {
    assert.equal(isRTCRequestAllowed({ ...base, path, method: "POST" }), true)
    for (const method of ["GET", "PATCH", "DELETE"])
      assert.equal(isRTCRequestAllowed({ ...base, path, method }), false)
  }
})
test("RTC IPC retains reads and existing management operations", () => {
  for (const [method, path] of [
    ["GET", "/rtc/capabilities"],
    ["GET", "/rtc/preferences"],
    ["GET", "/rtc/sessions/active?offset=100"],
    ["GET", `/rtc/sessions/${id}`],
    ["PATCH", `/rtc/sessions/${id}/participants/${id}`],
    ["PATCH", `/rtc/sessions/${id}`],
    ["PATCH", "/rtc/preferences"],
    ["POST", "/rtc/sessions"],
    ...["join", "takeover", "leave", "end", "invitations"].map((op) => [
      "POST",
      `/rtc/sessions/${id}/${op}`,
    ]),
    ...["accept", "reject"].map((op) => ["POST", `/rtc/invitations/${id}/${op}`]),
  ])
    assert.equal(isRTCRequestAllowed({ ...base, path, method }), true, `${method} ${path}`)
})
test("RTC IPC rejects arbitrary paths and malformed device or request metadata", () => {
  for (const path of [
    "https://evil.test/rtc/preferences",
    "/rtc/../admin",
    "/rtc/preferences?token=secret",
    `/rtc/sessions/${id}/microphone-request/respond/extra`,
    `/rtc/sessions/${id}/participants/${id}/request-microphone?user=other`,
    `/rtc/sessions/${"-".repeat(36)}/join`,
    "/rtc/sessions/active?offset=-1",
  ])
    assert.equal(isRTCRequestAllowed({ ...base, path, method: "POST" }), false)
  for (const patch of [
    { deviceId: "" },
    { deviceId: "device/other" },
    { ringDeviceId: "device/other" },
    { ringDeviceId: null },
    { ringDeviceId: {} },
    { key: "k".repeat(161) },
    { method: "toString" },
    { method: {} },
    { path: null },
  ])
    assert.equal(
      isRTCRequestAllowed({ ...base, path: "/rtc/preferences", method: "GET", ...patch }),
      false,
    )
})

test("RTC IPC accepts an independent stable ring device UUID", () => {
  assert.equal(
    isRTCRequestAllowed({ ...base, ringDeviceId: id, path: "/rtc/preferences", method: "PATCH" }),
    true,
  )
})

test("RTC IPC permits bounded target pages and group-member pages", () => {
  for (const path of [
    "/rtc/targets?kind=group&keyword=Team&offset=20&limit=20",
    "/rtc/targets?kind=user&keyword=%E7%94%A8%E6%88%B7&offset=0&limit=20",
    `/rtc/targets/${id}/members?offset=20&limit=20`,
  ])
    assert.equal(isRTCRequestAllowed({ ...base, path, method: "GET" }), true)
  for (const path of [
    "/rtc/targets?kind=app&limit=20",
    "/rtc/targets?kind=user&offset=-1",
    "/rtc/targets?kind=user&limit=1000",
    "/rtc/targets?kind=user&kind=group",
    "/rtc/targets?kind=user&token=secret",
    `/rtc/targets/${id}/members?offset=0&limit=20&kind=user`,
  ])
    assert.equal(isRTCRequestAllowed({ ...base, path, method: "GET" }), false)
})

test("RTC sharing stays on fixed meeting paths for every method", () => {
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    assert.equal(
      isRTCRequestAllowed({
        targetId: "target",
        deviceId: "device",
        path: "/rtc/sessions/11111111-1111-4111-8111-111111111111/share-link",
        method,
        key: "request",
      }),
      true,
    )
  }
  assert.equal(
    isRTCRequestAllowed({
      deviceId: "device",
      path: "https://external.invalid/share-link",
      method: "DELETE",
    }),
    false,
  )
})
