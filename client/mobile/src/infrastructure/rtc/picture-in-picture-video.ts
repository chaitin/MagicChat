import { RemoteVideoTrack, type ElementInfo, type Track } from "livekit-client";

/** LiveKit pauses even visible elements in the background unless marked as PiP. */
export function observePictureInPictureVideo(
  track: Track | undefined,
  size: { width: number; height: number },
) {
  if (!(track instanceof RemoteVideoTrack) || !track.isAdaptiveStream) return;
  const surface: ElementInfo = {
    element: {},
    width: () => size.width,
    height: () => size.height,
    visible: true,
    pictureInPicture: true,
    visibilityChangedAt: undefined,
    observe() {},
    stopObserving() {},
  };
  track.observeElementInfo(surface);
  return () => track.stopObservingElementInfo(surface);
}
