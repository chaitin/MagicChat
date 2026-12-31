import assert from "node:assert/strict";
import test from "node:test";
import { rtcPresentationLayout } from "../src/domain/rtc/video-layout.ts";
import { applyRTCSubscriptions } from "@/domain/rtc/rtc-subscriptions";

function peer(identity: string, sharing = false) {
  const publication = (source: string, muted = false) => ({
    trackSid: `${identity}-${source}`,
    source,
    isMuted: muted,
    isDesired: false,
    quality: 0,
    setSubscribed(subscribe: boolean) {
      this.isDesired = subscribe;
    },
    setVideoQuality(quality: number) {
      this.quality = quality;
    },
  });
  return {
    identity,
    videoTrackPublications: new Map([
      ["camera", publication("camera")],
      ["screen", publication("screen_share", !sharing)],
    ]),
    audioTrackPublications: new Map(),
  };
}

function active(peers: ReturnType<typeof peer>[]) {
  return peers
    .flatMap((p) => [...p.videoTrackPublications.values()])
    .filter((p) => p.isDesired);
}

test("subscribes the presenter's camera and share separately before tracks arrive, while keeping the nine-track budget on every page", () => {
  const peers = Array.from({ length: 100 }, (_, i) =>
    peer(`peer-${i}`, i === 99),
  );
  for (let page = 0; page < 15; page++) {
    const layout = rtcPresentationLayout(peers, {
      peoplePage: page,
      peopleLimit: 8,
    });
    assert.equal(layout.focus?.participant.identity, "peer-99");
    assert.equal(layout.focus?.source, "screen_share");
    assert.equal(layout.thumbnails[0].participant.identity, "peer-99");
    assert.equal(layout.thumbnails[0].source, "camera");
    assert.ok(layout.targets.length <= 9);
    for (const p of peers)
      for (const publication of p.videoTrackPublications.values()) {
        publication.setSubscribed = function (subscribe: boolean) {
          this.isDesired = subscribe;
          assert.ok(
            active(peers).length <= 9,
            "release the previous page before adding its replacement",
          );
        };
      }
    applyRTCSubscriptions(peers, layout.targets, 9);
    assert.ok(active(peers).length <= 9);
    assert.equal(
      peers[99].videoTrackPublications.get("screen")!.isDesired,
      true,
    );
    assert.equal(peers[99].videoTrackPublications.get("screen")!.quality, 2);
    assert.equal(
      peers[99].videoTrackPublications.get("camera")!.isDesired,
      true,
    );
    assert.equal(peers[99].videoTrackPublications.get("camera")!.quality, 0);
  }
});

test("camera focus and a collapsed people strip apply only to the viewer's visible tracks", () => {
  const peers = [peer("presenter", true), peer("other")];
  let layout = rtcPresentationLayout(peers);
  layout = rtcPresentationLayout(peers, {
    pinnedCamera: { identity: "other", shareKey: layout.share!.key },
  });
  assert.equal(layout.focus?.participant.identity, "other");
  assert.equal(layout.focus?.source, "camera");
  assert.equal(layout.thumbnails[0].source, "screen_share");
  applyRTCSubscriptions(peers, layout.targets, 9);
  assert.equal(peers[1].videoTrackPublications.get("camera")!.quality, 2);
  assert.equal(peers[0].videoTrackPublications.get("camera")!.quality, 0);
  const hidden = rtcPresentationLayout(peers, { peopleHidden: true });
  applyRTCSubscriptions(peers, hidden.targets, 9);
  assert.equal(active(peers).length, 1);
  assert.equal(active(peers)[0].source, "screen_share");
  assert.ok(
    peers.every((p) => !p.videoTrackPublications.get("camera")!.isMuted),
  );
});

test("selects shares independently of the people page and ignores a pin belonging to a finished share", () => {
  const peers = [peer("first", true), peer("second", true), peer("third")];
  const first = rtcPresentationLayout(peers);
  const secondKey = first.shares[1].key;
  const selected = rtcPresentationLayout(peers, {
    selectedShare: secondKey,
    peoplePage: 99,
    pinnedCamera: { identity: "third", shareKey: first.share!.key },
  });
  assert.equal(selected.focus?.participant.identity, "second");
  assert.equal(selected.focus?.source, "screen_share");
  assert.equal(selected.page, selected.pages - 1);
  peers[1].videoTrackPublications.get("screen")!.isMuted = true;
  assert.equal(
    rtcPresentationLayout(peers, { selectedShare: secondKey }).share
      ?.participant.identity,
    "first",
  );
});

test("handles off-camera placeholders, local previews, stale publications, and duplicate requests without spending remote slots", () => {
  const peers = [peer("presenter", true), peer("off"), peer("third")];
  peers[1].videoTrackPublications.get("camera")!.isMuted = true;
  const layout = rtcPresentationLayout(peers, { localIdentity: "me" });
  applyRTCSubscriptions(
    peers,
    [
      { identity: "me", source: "camera", quality: 0 },
      ...layout.targets,
      ...layout.targets,
    ],
    3,
  );
  assert.equal(active(peers).length, 3);
  applyRTCSubscriptions(
    peers,
    [
      {
        identity: "presenter",
        source: "screen_share",
        trackSid: "retired",
        quality: 2,
      },
    ],
    9,
  );
  assert.equal(active(peers).length, 0);
  peers[0].videoTrackPublications.get("screen")!.trackSid = "replacement";
  const replacement = rtcPresentationLayout(peers);
  assert.equal(replacement.targets[0].trackSid, "replacement");
  applyRTCSubscriptions(peers, replacement.targets, 9);
  assert.equal(peers[0].videoTrackPublications.get("screen")!.isDesired, true);
});

test("returns to a clamped camera grid or active speaker after the last share ends", () => {
  const peers = Array.from({ length: 20 }, (_, i) =>
    peer(`peer-${i}`, i === 19),
  );
  const share = rtcPresentationLayout(peers).share!;
  peers[19].videoTrackPublications.get("screen")!.isMuted = true;
  const grid = rtcPresentationLayout(peers, {
    page: 1,
    peoplePage: 9,
    selectedShare: share.key,
    pinnedCamera: { identity: "peer-0", shareKey: share.key },
  });
  assert.equal(grid.share, undefined);
  assert.equal(grid.grid[0].participant.identity, "peer-9");
  assert.equal(grid.grid.length, 9);
  const speaker = rtcPresentationLayout(peers, {
    speakerView: true,
    activeSpeaker: "peer-8",
  });
  assert.equal(speaker.focus?.participant.identity, "peer-8");
  assert.equal(speaker.thumbnails.length, 3);
  assert.ok(speaker.thumbnails.every((tile) => tile.participant.identity !== "peer-8"));
  assert.equal(rtcPresentationLayout(peers.slice(0, 2), { page: 9 }).page, 0);
  assert.deepEqual(rtcPresentationLayout([]).targets, []);
});
