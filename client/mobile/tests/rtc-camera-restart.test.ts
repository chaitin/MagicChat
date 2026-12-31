import assert from "node:assert/strict"
import test from "node:test"
import { LocalVideoTrack, Track, TrackEvent } from "livekit-client"

test("camera restart keeps exactly one ended listener and releases old captures", async (t) => {
  const tracks: CameraTrack[] = []
  class CameraTrack extends EventTarget {
    id = `camera-${tracks.length}`
    kind = "video"
    enabled = true
    muted = false
    readyState = "live"
    listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
    constructor() { super(); tracks.push(this) }
    getSettings() { return { width: 640, height: 360, deviceId: "camera" } }
    getConstraints() { return {} }
    async applyConstraints() {}
    stop() { this.readyState = "ended" }
    addEventListener(type: string, callback: EventListenerOrEventListenerObject) {
      const listeners = this.listeners.get(type) ?? new Set()
      assert.equal(listeners.has(callback), false, `duplicate ${type} listener`)
      listeners.add(callback)
      this.listeners.set(type, listeners)
      super.addEventListener(type, callback)
    }
    removeEventListener(type: string, callback: EventListenerOrEventListenerObject) {
      this.listeners.get(type)?.delete(callback)
      super.removeEventListener(type, callback)
    }
  }
  class CaptureStream {
    tracks: CameraTrack[]
    constructor(tracks: CameraTrack[]) { this.tracks = tracks }
    getTracks() { return this.tracks }
    getVideoTracks() { return this.tracks }
    getAudioTracks() { return [] }
  }
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  const streamDescriptor = Object.getOwnPropertyDescriptor(globalThis, "MediaStream")
  Object.defineProperty(globalThis, "MediaStream", { configurable: true, value: CaptureStream })
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getUserMedia: async () => new CaptureStream([new CameraTrack()]) },
  } })
  t.after(() => {
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor)
    else Reflect.deleteProperty(globalThis, "navigator")
    if (streamDescriptor) Object.defineProperty(globalThis, "MediaStream", streamDescriptor)
    else Reflect.deleteProperty(globalThis, "MediaStream")
  })
  const video = new LocalVideoTrack(new CameraTrack() as unknown as MediaStreamTrack, {}, false)
  t.after(() => video.stop())
  for (let count = 0; count < 5; count++) {
    await video.restartTrack()
    await video.mute()
    await video.unmute()
  }
  assert.ok(tracks.length >= 6)
  for (const old of tracks.slice(0, -1)) {
    assert.equal(old.readyState, "ended")
    assert.equal(old.listeners.get("ended")?.size, 0)
  }
  assert.equal(tracks.at(-1)?.listeners.get("ended")?.size, 1)
  let ended = 0
  video.on("ended", () => { ended++ })
  tracks.at(-1)!.dispatchEvent(new Event("ended"))
  assert.equal(ended, 1)
})


for (const os of ["ios", "android"]) test(os + " flips a live camera without replacing the preview session, then reacquires on unmute", async (t) => {
  let acquisitions = 0, stops = 0, restarted = 0
  class CameraTrack extends EventTarget {
    id = `camera-${acquisitions++}`
    kind = "video"
    enabled = true
    muted = false
    readyState = "live"
    constraints: MediaTrackConstraints
    constructor(constraints: MediaTrackConstraints = { facingMode: "user", deviceId: "front" }) { super(); this.constraints = constraints }
    getSettings() { return { ...this.constraints, width: 640, height: 360 } }
    getConstraints() { return this.constraints }
    async applyConstraints(constraints: MediaTrackConstraints) {
      this.constraints = { ...constraints,
        facingMode: constraints.facingMode ?? this.constraints.facingMode,
        deviceId: constraints.deviceId ?? this.constraints.deviceId }
    }
    stop() { stops++; this.readyState = "ended" }
  }
  class CaptureStream {
    tracks: CameraTrack[]
    constructor(tracks: CameraTrack[]) { this.tracks = tracks }
    getTracks() { return this.tracks }
    getVideoTracks() { return this.tracks }
    getAudioTracks() { return [] }
  }
  for (const [key, value] of Object.entries({
    MediaStream: CaptureStream,
    LiveKitReactNativeGlobal: { platform: os },
    navigator: { product: "ReactNative", mediaDevices: {
      getUserMedia: async ({ video }: { video: MediaTrackConstraints }) => new CaptureStream([new CameraTrack(video)]),
    } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const source = new CameraTrack()
  const track = new LocalVideoTrack(source as unknown as MediaStreamTrack, {}, false)
  await new Promise(resolve => setImmediate(resolve))
  track.source = Track.Source.Camera
  track.on(TrackEvent.Restarted, () => restarted++)
  t.after(() => track.stop())
  const stream = track.mediaStream
  for (const facingMode of ["environment", "user", "environment"] as const) {
    await track.restartTrack({ facingMode, deviceId: facingMode === "user" ? "front" : "back" })
    assert.equal(track.mediaStreamTrack, source)
    assert.equal(track.mediaStream, stream)
    assert.equal(track.mediaStreamTrack.getSettings().facingMode, facingMode)
  }
  assert.equal(restarted, 3)
  assert.equal(acquisitions, 1)
  assert.equal(stops, 0)
  await track.mute()
  assert.equal(source.readyState, "ended")
  await track.unmute()
  assert.equal(acquisitions, 2)
  assert.notEqual(track.mediaStreamTrack, source)
  assert.equal(track.mediaStreamTrack.getSettings().facingMode, "environment")
})
