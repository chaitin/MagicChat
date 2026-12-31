import assert from "node:assert/strict";
import test from "node:test";
import { rtcMobileVideoLayout } from "../src/domain/rtc/video-layout.ts";
import { applyRTCSubscriptions, rtcMainVideo } from "@/domain/rtc/rtc-subscriptions";

function participant(identity: string, speaking = false, sharing = false) {
  const publication = (source: string, isMuted = false) => ({
    source,
    isMuted,
    isDesired: false,
    setSubscribed(value: boolean) {
      this.isDesired = value;
    },
  });
  return {
    identity,
    isSpeaking: speaking,
    videoTrackPublications: new Map([
      ["camera", publication("camera")],
      ["screen", publication("screen_share", !sharing)],
    ]),
    audioTrackPublications: new Map([["mic", publication("microphone")]]),
  };
}

test("speaker view follows dominant speaker and updates only visible video subscriptions", () => {
  const members = Array.from({ length: 20 }, (_, i) =>
    participant(`p${i}`, i === 5),
  );
  let layout = rtcMobileVideoLayout(members, true, 0, "p5");
  assert.deepEqual(
    layout.visible.map((p) => p.identity),
    ["p5"],
  );
  applyRTCSubscriptions(
    members,
    layout.visible.map((p) => p.identity),
    4,
  );
  assert.equal(
    members[5].videoTrackPublications.get("camera")!.isDesired,
    true,
  );
  layout = rtcMobileVideoLayout(members, true, 0, "p8");
  applyRTCSubscriptions(
    members,
    layout.visible.map((p) => p.identity),
    4,
  );
  assert.equal(
    members[5].videoTrackPublications.get("camera")!.isDesired,
    false,
  );
  assert.equal(
    members[8].videoTrackPublications.get("camera")!.isDesired,
    true,
  );
  assert.ok(
    members.every((p) => p.audioTrackPublications.get("mic")!.isDesired),
  );
});

test("an unsubscribed screen share takes precedence over the speaker and returns to the speaker when muted", () => {
  const members = [
    participant("silent"),
    participant("speaker", true),
    participant("share", false, true),
  ];
  assert.equal(
    rtcMobileVideoLayout(members, true, 0, "speaker").visible[0].identity,
    "share",
  );
  members[2].videoTrackPublications.get("screen")!.isMuted = true;
  assert.equal(
    rtcMobileVideoLayout(members, true, 0, "speaker").visible[0].identity,
    "speaker",
  );
});

test("grid pages stay in member order during speech and clamp after members leave", () => {
  const members = Array.from({ length: 20 }, (_, i) =>
    participant(`p${i}`, i === 8),
  );
  const page = rtcMobileVideoLayout(members, false, 1, "p8");
  assert.equal(page.pages, 3);
  assert.deepEqual(
    page.visible.map((p) => p.identity),
    ["p9", "p10", "p11", "p12", "p13", "p14", "p15", "p16", "p17"],
  );
  assert.equal(rtcMobileVideoLayout(members.slice(0, 2), false, 2).page, 0);
  assert.deepEqual(rtcMobileVideoLayout([], true, 0).visible, []);
  assert.equal(rtcMobileVideoLayout(members, true, 2).pages, 1);
  assert.equal(rtcMobileVideoLayout(members, true, 2).visible.length, 1);
});

test("the visible mobile page promotes a live camera before remote avatars", () => {
  const members = [participant("me"), participant("off"), participant("video")];
  members[1].videoTrackPublications.get("camera")!.isMuted = true;
  const layout = rtcMobileVideoLayout(members, false, 0);
  assert.equal(rtcMainVideo(layout.visible, "me"), "video");
  members[2].videoTrackPublications.get("camera")!.isMuted = true;
  assert.equal(rtcMainVideo(layout.visible, "me"), "me");
  members[2].videoTrackPublications.get("screen")!.isMuted = false;
  assert.equal(rtcMainVideo(layout.visible, "me"), "video");
});
