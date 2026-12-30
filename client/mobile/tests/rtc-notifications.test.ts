import assert from "node:assert/strict";
import test from "node:test";
import { parsePushNotificationData } from "../src/notifications/push-types.ts";
import { normalizeJPushNotificationResponse } from "../src/notifications/jpush-notification-response.ts";
import { normalizeRTCPreferences } from "@/adapters/sdk/meeting-preferences";

test("RTC incoming and cancelled notifications retain opaque authenticated routes", () => {
  for (const event of ["rtc.invitation.created", "rtc.invitation.cancelled"]) {
    const payload = {
      event,
      grant_id: "grant",
      route_token: "a".repeat(43),
      token: "untrusted-media-token",
      rtc_session_id: "untrusted-session",
    };
    assert.deepEqual(parsePushNotificationData(payload), {
      event,
      grantId: "grant",
      routeToken: "a".repeat(43),
    });
    const native = normalizeJPushNotificationResponse({
      event,
      grantId: "grant",
      routeToken: "a".repeat(43),
      date: Date.now(),
    });
    assert.equal(native?.data.event, event);
  }
  assert.equal(
    parsePushNotificationData({
      event: "rtc.join",
      grant_id: "grant",
      route_token: "a".repeat(43),
    }),
    null,
  );
  assert.equal(
    normalizeJPushNotificationResponse({
      event: "rtc.invitation.created",
      routeToken: "a".repeat(43),
      date: Date.now(),
    }),
    null,
  );
});
test("RTC settings reject invalid receive ranges and non-boolean DND", () => {
  assert.deepEqual(
    normalizeRTCPreferences({ receive_calls: "friends", do_not_disturb: true }),
    {
      receive_calls: "friends",
      do_not_disturb: true,
      device_ring_enabled: true,
    },
  );
  assert.equal(
    normalizeRTCPreferences({
      receive_calls: "members",
      do_not_disturb: false,
      device_ring_enabled: false,
    }).device_ring_enabled,
    false,
  );
  for (const value of [
    undefined,
    {},
    { receive_calls: "everyone", do_not_disturb: false },
    { receive_calls: "nobody", do_not_disturb: "false" },
  ])
    assert.throws(() => normalizeRTCPreferences(value));
});
