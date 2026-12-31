import assert from "node:assert/strict";
import test from "node:test";
import { RemoteVideoTrack, Track, TrackEvent, type ElementInfo } from "livekit-client";
import { observePictureInPictureVideo } from "../src/infrastructure/rtc/picture-in-picture-video.ts";

class BackgroundVideo extends RemoteVideoTrack {
  enterBackground() { this.isInBackground = true; }
}

test("system PiP resumes adaptive video after background visibility was already lost", () => {
  const video = new BackgroundVideo(
    { id: "camera", kind: "video" } as MediaStreamTrack,
    "camera", {} as RTCRtpReceiver, { pauseVideoInBackground: true },
  );
  video.enterBackground();
  const visibility: boolean[] = [];
  video.on(TrackEvent.VisibilityChanged, (visible) => visibility.push(visible));
  const viewport: ElementInfo = {
    element: {}, width: () => 320, height: () => 180,
    visible: false, pictureInPicture: false, visibilityChangedAt: undefined,
    observe() {}, stopObserving() {},
  };
  video.observeElementInfo(viewport);
  assert.equal(visibility.at(-1), false, "the native background viewport pauses adaptive video");
  const stop = observePictureInPictureVideo(video, { width: 320, height: 180 });
  assert.ok(stop);
  assert.equal(visibility.at(-1), true, "PiP restores video even after AppState reported background");
  video.setStreamState(Track.StreamState.Active);
  assert.equal(visibility.at(-1), true, "later background refreshes must keep PiP visible");
  stop();
  assert.equal(visibility.at(-1), false, "dismissing PiP releases the visibility override");
  video.stopObservingElementInfo(viewport);
});

test("PiP observation ignores missing and non-adaptive video tracks", () => {
  const size = { width: 320, height: 180 };
  assert.equal(observePictureInPictureVideo(undefined, size), undefined);
  const video = new RemoteVideoTrack(
    { id: "camera", kind: "video" } as MediaStreamTrack,
    "camera", {} as RTCRtpReceiver,
  );
  assert.equal(observePictureInPictureVideo(video, size), undefined);
});
