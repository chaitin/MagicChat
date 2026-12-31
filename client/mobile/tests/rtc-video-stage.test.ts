import assert from "node:assert/strict";
import test from "node:test";
import { rtcVideoStage } from "../src/domain/rtc/video-stage.ts";
import { rtcPresentationLayout } from "../src/domain/rtc/video-layout.ts";
test("portrait gallery uses a balanced grid rather than a tall list", () => {
  const four = rtcVideoStage(395, 630, 4, false);
  assert.equal(new Set(four.map((tile) => tile.left)).size, 2);
  assert.equal(new Set(four.map((tile) => tile.top)).size, 2);
  const nine = rtcVideoStage(395, 590, 9, false);
  assert.equal(new Set(nine.map((tile) => tile.left)).size, 3);
  assert.equal(new Set(nine.map((tile) => tile.top)).size, 3);
});
for (const [width, height] of [[358, 540], [358, 280], [800, 260], [1000, 650]]) {
  for (const people of [1, 2, 4, 6, 9, 25]) {
    test(`${people} participants stay visible and pageable inside ${width}x${height}`, () => {
      const peers = Array.from({ length: people }, (_, i) => ({ identity: `p${i}`, videoTrackPublications: new Map() }));
      for (const speakerView of [false, true]) {
        const all = new Set<string>();
        const first = rtcPresentationLayout(peers, { speakerView, activeSpeaker: "p0", peopleLimit: 3 });
        for (let page = 0; page < first.pages; page++) {
          const layout = rtcPresentationLayout(peers, { speakerView, activeSpeaker: "p0", peopleLimit: 3, page, peoplePage: page });
          const tiles = layout.focus ? [layout.focus, ...layout.thumbnails] : layout.grid;
          assert.equal(tiles.length, layout.targets.length);
          assert.ok(tiles.length <= 9);
          tiles.forEach((tile) => all.add(tile.participant.identity));
          const frames = rtcVideoStage(width, height, tiles.length, !!layout.focus);
          for (const [i, frame] of frames.entries()) {
            assert.ok(frame.width > 0 && frame.height > 0);
            assert.ok(frame.left >= -0.001 && frame.top >= 0);
            assert.ok(frame.left + frame.width <= width + 0.001);
            assert.ok(frame.top + frame.height <= height + 0.001);
            for (const other of frames.slice(i + 1)) {
              assert.ok(frame.left + frame.width <= other.left + .001 || other.left + other.width <= frame.left + .001 || frame.top + frame.height <= other.top + .001 || other.top + other.height <= frame.top + .001);
            }
          }
          assert.equal(Math.max(...frames.map((f) => f.top + f.height)), height);
        }
        assert.equal(all.size, people, "every participant is reachable, including cameras turned off");
      }
    });
  }
}
