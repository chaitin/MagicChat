import { applyRTCAudioSubscriptions, applyRTCSubscriptions, rtcCameraPublishOptions, rtcMicrophonePublishOptions, RTCAudioSubscriptions } from "@/domain/rtc/rtc-subscriptions"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { AudioFocusManager } from "../src/domain/audio/audio-focus.ts"
import {
  rtcMediaFailure,
  rtcSDKConnectOptions,
  rtcSDKReconnectPolicy,
} from "@/domain/rtc/rtc-media-recovery"

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function harness(platform: "native", nativeSystem: any = null, os = "android") {
  const source = await readFile(
    new URL(`../src/features/rtc/rtc-media.${platform}.ts`, import.meta.url),
    "utf8",
  )
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const focus = new AudioFocusManager()
  const backgroundTasks = new Map<string, () => () => Promise<void>>()
  const rooms: any[] = []
  const events: string[] = []
  const plans: (() => Promise<void>)[] = []
  const cameraPlans: (() => Promise<void>)[] = []
  const screenPlans: (() => Promise<void>)[] = []
  const audioPlans: (() => Promise<void>)[] = []
  const audioElements: any[] = []
  const audioConfigurations: any[] = []
  const appleConfigurations: any[] = []
  const automaticPolicies: any[] = []
  const configurationPlans: (() => Promise<void>)[] = []
  let automaticPolicy: any
  let currentAudioConfiguration: any
  let outputOverride = "default"
  let headset = false
  let recording = false
  let voiceProcessing = true
  const copy = (value: any) => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  const cameraCalls: { room: Room; enabled: boolean }[] = []
  class Room {
    options: any
    remoteParticipants = new Map()
    callbacks = new Map<string, Function[]>()
    connectOptions: any
    disconnected = false
    canPlaybackAudio = false
    audioStarts = 0
    async startAudio() {
      this.audioStarts++
      await audioPlans.shift()?.()
      this.canPlaybackAudio = true
      this.emit("AudioPlaybackStatusChanged")
    }
    localParticipant = {
      isScreenShareEnabled: false,
      getTrackPublication: () => undefined,
      setScreenShareEnabled: async (enabled: boolean) => {
        await screenPlans.shift()?.()
        this.localParticipant.isScreenShareEnabled = enabled
        this.emit(enabled ? "LocalTrackPublished" : "LocalTrackUnpublished")
      },
      setMicrophoneEnabled: async (enabled: boolean, capture: unknown, publish: unknown) => {
        events.push(JSON.stringify({microphone: enabled, capture, publish}))
      },
      setCameraEnabled: async (enabled: boolean) => {
        cameraCalls.push({ room: this, enabled })
        await cameraPlans.shift()?.()
      },
    }
    constructor(options: any) {
      this.options = options
      rooms.push(this)
    }
    on(event: string, fn: Function) {
      this.callbacks.set(event, [...(this.callbacks.get(event) ?? []), fn])
    }
    removeAllListeners() {
      this.callbacks.clear()
    }
    emit(event: string, ...args: unknown[]) {
      for (const fn of this.callbacks.get(event) ?? []) fn(...args)
    }
    async connect(_url: string, _token: string, options: any) {
      this.connectOptions = options
      await plans.shift()?.()
    }
    async disconnect() {
      this.disconnected = true
    }
  }
  const exports: any = {}
  const eventNames = new Proxy({} as Record<string, string>, {
    get: (_target, key) => String(key),
  })
  runInNewContext(compiled, {
    exports,
    crypto: { getRandomValues() {} },
    document: { body: { append(element: any) { audioElements.push(element) } } },
    require: (name: string) => {
      if(name==="expo-clipboard")return {setStringAsync:async()=>{}}
      if(name==="@/domain/rtc/participant")return {participantID:(v:any)=>v.principal_id??v.user_id,participantMatches:(v:any,id:string)=>v.principal_id===id||v.user_id===id}

      if (name.endsWith("rtc/rtc-subscriptions"))
        return { applyRTCAudioSubscriptions, applyRTCSubscriptions, rtcCameraPublishOptions, rtcMicrophonePublishOptions, RTCAudioSubscriptions }
      if (name === "@/domain/audio/audio-focus") return { audioFocus: focus }
      if (name.endsWith("rtc/rtc-media-recovery"))
        return { rtcMediaFailure, rtcSDKConnectOptions, rtcSDKReconnectPolicy }
      if (name === "expo-modules-core")
        return { requireOptionalNativeModule: () => nativeSystem }
      if (name === "react-native") return { AppRegistry: { registerHeadlessTask: (key: string, provider: () => () => Promise<void>) => backgroundTasks.set(key, provider) }, Platform: { OS: os } }
      if (name === "expo-crypto") return {}
      if (name === "@livekit/react-native-webrtc")
        return {
          permissions: { request: async ({ name }: { name: string }) => { events.push(name); return true } },
          mediaDevices: {
            enumerateDevices: async () => ["front", "environment"].map(facing => ({ kind: "videoinput", deviceId: facing, facing })),
            getUserMedia: async () => { events.push("capture"); return { getTracks: () => [] } },
          },
        }
      if (name === "@livekit/react-native")
        return {
          registerGlobals() {},
          AudioEngineMuteMode: { VoiceProcessing: 0, RestartEngine: 1 },
          AudioDeviceModule: {
            getMuteMode: () => 0,
            setMuteMode: async (mode: number) => { events.push("mute:" + mode) },
            isRecording: () => recording,
            isVoiceProcessingEnabled: () => voiceProcessing,
            setAutomaticAudioSessionConfiguration(policy: any) {
              automaticPolicy = copy(policy)
              automaticPolicies.push(automaticPolicy)
            },
          },
          setupIOSAudioManagement(_speaker: boolean, policy: any) {
            automaticPolicy = policy ? copy({ ...policy, deactivateOnStop: policy.deactivateOnStop ?? true }) : undefined
            automaticPolicies.push(automaticPolicy)
            events.push(policy ? "playout:" + policy.playout.audioCategory : "default-policy")
          },
          AndroidAudioTypePresets: { communication: {} },
          AudioSession: {
            configureAudio: async (config: any) => {
              audioConfigurations.push(copy(config))
              events.push("configure")
            },
            setAppleAudioConfiguration: async (config: any) => {
              appleConfigurations.push(copy(config))
              events.push(config.audioCategory + ":" + config.audioMode)
              await configurationPlans.shift()?.()
              currentAudioConfiguration = copy(config)
            },
            startAudioSession: async () => {
              events.push("start")
            },
            stopAudioSession: async () => {
              events.push("stop")
            },
            selectAudioOutput: async (id: string) => { events.push("route:" + id); outputOverride = id },
          },
        }
      if (name === "livekit-client") return { Room, RoomEvent: eventNames, Track: { Source: { Camera: "camera", ScreenShareAudio: "screen_share_audio" } } }
      throw new Error(name)
    },
  })
  const result = {
    livekit_url: "wss://rtc.test",
    token: "opaque",
    connection_id: "connection",
    expires_at: new Date(Date.now() + 20000).toISOString(),
    snapshot: { server_time: new Date().toISOString() },
  }
  return {
    media: new exports.MobileRTCMedia(),
    focus,
    rooms,
    backgroundTasks,
    plans,
    cameraPlans,
    screenPlans,
    cameraCalls,
    audioPlans,
    audioElements,
    audioConfigurations,
    appleConfigurations,
    automaticPolicies,
    configurationPlans,
    headset(connected: boolean) { headset = connected },
    // Model the SDK's native default/force_speaker semantics. A default route
    // goes to the receiver/headset only when the session permits that route.
    audioRoute() {
      if (outputOverride === "force_speaker") return "speaker"
      if (headset) return "headset"
      return currentAudioConfiguration?.audioCategoryOptions?.includes("defaultToSpeaker") ||
        currentAudioConfiguration?.audioMode === "videoChat" ? "speaker" : "earpiece"
    },
    engineState(input: boolean, processing = true) {
      recording = input
      voiceProcessing = processing
      if (automaticPolicy) currentAudioConfiguration = copy(input
        ? processing ? automaticPolicy.recording : automaticPolicy.recordingWithoutVoiceProcessing
        : automaticPolicy.playout)
    },
    events,
    result,
  }
}

for (const platform of ["native"] as const) {
  test("desktop overlay permission is requested before media acquisition, and refusal still permits a call", async () => {
    for (const allowed of [true, false]) {
      let requested = false
      const h = await harness("native", { requestDesktopAudioDockPermissionAsync: async () => { requested = true; return allowed } })
      await h.media.requestPermissions(false)
      assert.equal(requested, true)
      assert.deepEqual(h.events, ["microphone"], "Android permission checks do not open a second capture session")
      await h.media.requestPermissions(true)
      assert.deepEqual(h.events, ["microphone", "microphone", "camera"])
    }
  })
  test("iOS meeting permissions never request Android's desktop overlay permission", async () => {
    const h = await harness("native", { requestDesktopAudioDockPermissionAsync: () => assert.fail("Android-only permission") }, "ios")
    await h.media.requestPermissions(false)
    assert.deepEqual(h.events, ["microphone"])
    await h.media.requestPermissions(true)
    assert.deepEqual(h.events, ["microphone", "microphone", "camera"])
  })
  test(platform + ": microphone uses the speech budget", async () => {
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    await h.media.microphone(true)
    assert.ok(h.events.includes(JSON.stringify({microphone: true, publish: rtcMicrophonePublishOptions()})))
    await h.media.disconnect()
  })
  test("iOS prepares AVKit audio before activating muted video meetings, not calls", async () => {
    for (const kind of ["meeting", "call"]) {
      const h = await harness(platform, null, "ios")
      await h.media.connect({ ...h.result, snapshot: { ...h.result.snapshot, kind, media_mode: "video" } }, () => {})
      assert.deepEqual(h.events, kind === "meeting" ? ["configure", "playout:playAndRecord", "mute:1", "playAndRecord:videoChat", "start"] : ["configure", "start"])
      const publish = h.rooms[0].options.publishDefaults
      assert.equal(publish.videoCodec, kind === "meeting" ? "vp8" : "h264")
      assert.deepEqual(publish.videoEncoding, rtcCameraPublishOptions().videoEncoding)
      await h.media.disconnect()
      assert.equal(h.events.includes("default-policy"), kind === "meeting")
      assert.equal(h.events.includes("mute:0"), kind === "meeting")
    }
  })
  test("iOS audio meetings keep AVKit eligible while muted without changing the video mute mode", async () => {
    const h = await harness(platform, null, "ios")
    await h.media.connect({ ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: "audio" } }, () => {})
    assert.deepEqual(h.events, ["configure", "playout:playAndRecord", "playAndRecord:voiceChat", "start"])
    await h.media.disconnect()
    assert.ok(h.events.includes("default-policy"))
    assert.equal(h.events.some(event => event.startsWith("mute:")), false)
  })
  for (const os of ["ios", "android"]) test(os + ": flip only the active camera and keep the publication", async () => {
    const h = await harness(platform, null, os)
    await h.media.connect(h.result, () => {})
    const calls: string[] = []
    const source = (facingMode: string) => ({ readyState: "live", getSettings: () => ({ facingMode }) })
    const track = {
      mediaStreamTrack: source("user"),
      async restartTrack(options: any) {
        calls.push(options.facingMode)
        assert.equal(options.deviceId, options.facingMode === "user" ? "front" : "environment")
        assert.equal(options.resolution.frameRate, 15)
        this.mediaStreamTrack = source(options.facingMode)
      },
    }
    const publication = { videoTrack: track, isMuted: false }
    Object.assign(h.rooms[0].localParticipant, {
      isCameraEnabled: true, getTrackPublication: (kind: string) => kind === "camera" ? publication : undefined,
    })
    await Promise.all([h.media.switchCamera(), h.media.switchCamera()])
    await h.media.switchCamera()
    assert.deepEqual(calls, ["environment", "user"])
    publication.isMuted = true
    await h.media.switchCamera()
    publication.isMuted = false
    await Promise.all([h.media.switchCamera(), h.media.camera(false)])
    await Promise.all([h.media.switchCamera(), h.media.disconnect()])
    assert.deepEqual(calls, ["environment", "user"])
    assert.deepEqual(h.cameraCalls.map(call => call.enabled), [false])
  })
  test(`${platform}: background camera shutdown waits for a pending enable and leaves capture off`, async () => {
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    const gate = deferred()
    h.cameraPlans.push(() => gate.promise)
    const enabling = h.media.camera(true)
    await flush()
    const disabling = h.media.camera(false)
    await flush()
    assert.deepEqual(
      h.cameraCalls.map((call) => call.enabled),
      [true],
    )
    gate.resolve()
    await Promise.all([enabling, disabling])
    assert.deepEqual(
      h.cameraCalls.map((call) => call.enabled),
      [true, false],
    )
    await h.media.disconnect()
  })
  test(`${platform}: queued camera changes cannot capture on a replacement Room`, async () => {
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    const oldRoom = h.media.room
    const gate = deferred()
    h.cameraPlans.push(() => gate.promise)
    const enabling = h.media.camera(true)
    await flush()
    const queued = h.media.camera(true)
    const closing = h.media.disconnect()
    gate.resolve()
    await closing
    await h.media.connect(h.result, () => {})
    await Promise.all([enabling, queued])
    assert.equal(h.cameraCalls.length, 1)
    assert.equal(h.cameraCalls[0].room, oldRoom)
    assert.notEqual(h.media.room, oldRoom)
    await h.media.disconnect()
  })
  test(`${platform}: speaker changes refresh the visible video layout`, async () => {
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    const previous = h.media.getSnapshot()
    h.rooms[0].activeSpeakers = [{ identity: "speaker" }]
    h.rooms[0].emit("ActiveSpeakersChanged")
    assert.ok(h.media.getSnapshot() > previous)
    await h.media.disconnect()
  })
  test(`${platform}: shutdown during cleanup cannot create a late Room`, async () => {
    const h = await harness(platform)
    const pending = h.media
      .connect(h.result, () => {})
      .catch((error: any) => error)
    await h.media.disconnect()
    assert.equal((await pending).code, "media_cancelled")
    assert.equal(h.rooms.length, 0)
  })
  test(`${platform}: initial signal errors are classified and release tracks/audio focus`, async () => {
    const h = await harness(platform)
    let callbacks = 0
    h.plans.push(async () => {
      h.rooms[0].emit("Disconnected")
      throw { reasonName: "InternalError", context: { status: 503 } }
    })
    await assert.rejects(
      h.media.connect(h.result, () => {
        callbacks++
      }),
      { code: "media_retry" },
    )
    assert.equal(callbacks, 0)
    assert.equal(h.rooms[0].disconnected, true)
    assert.equal(h.focus.callActive(), false)
    assert.equal(h.rooms[0].connectOptions.maxRetries, 0)
    if (platform === "web")
      assert.equal(h.rooms[0].options.publishDefaults.videoCodec, "h264")
  })
  test(`${platform}: SDK recovery events come only from the active Room`, async () => {
    const h = await harness(platform)
    const states: string[] = []
    let disconnected = 0
    await h.media.connect(
      h.result,
      () => {
        disconnected++
      },
      (state: string) => states.push(state),
    )
    h.rooms[0].emit("SignalReconnecting")
    h.rooms[0].emit("Reconnected")
    assert.deepEqual(states, ["reconnecting", "reconnected"])
    await h.media.disconnect()
    h.rooms[0].emit("Disconnected")
    assert.equal(disconnected, 0)
  })
  test(`${platform}: old connect resolution cannot disconnect a replacement Room`, async () => {
    const h = await harness(platform)
    const gate = deferred()
    h.plans.push(() => gate.promise)
    const old = h.media.connect(h.result, () => {}).catch((error: any) => error)
    await flush()
    await h.media.disconnect()
    await h.media.connect(h.result, () => {})
    gate.resolve()
    assert.equal((await old).code, "media_cancelled")
    assert.equal(h.media.room, h.rooms[1])
    assert.equal(h.rooms[1].disconnected, false)
    await h.media.disconnect()
    assert.equal(h.focus.callActive(), false)
  })
}

test("native: logout while waiting for recording cleanup releases the call reservation before audio setup", async () => {
  const h = await harness("native")
  const gate = deferred()
  await h.focus.acquire("recording", () => gate.promise)
  const pending = h.media
    .connect(h.result, () => {})
    .catch((error: any) => error)
  await flush()
  await h.media.disconnect()
  gate.resolve()
  assert.equal((await pending).code, "media_cancelled")
  assert.equal(h.rooms.length, 0)
  assert.equal(h.focus.callActive(), false)
  assert.deepEqual(h.events, [])
})

for (const failure of ["unavailable", "rejected"] as const) {
  test(`native: Bluetooth/system route ${failure} falls back to SDK output`, async () => {
    const h = await harness("native", { setSpeakerAsync: async () => {
      if (failure === "rejected") throw new Error("route disconnected")
      return false
    } })
    await h.media.connect(h.result, () => {})
    await h.media.speaker(true)
    await h.media.speaker(false)
    assert.deepEqual(h.events.filter(e => e.startsWith("route:")), ["route:speaker", "route:earpiece"])
    await h.media.disconnect()
  })
}

for (const mode of ["audio", "video"]) test(`iOS ${mode} meeting switches speaker and receiver across audio-engine changes`, async () => {
  const h = await harness("native", null, "ios")
  await h.media.connect({ ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: mode } }, () => {})
  for (const enabled of [false, true, false]) {
    await h.media.speaker(enabled)
    assert.equal(h.audioRoute(), enabled ? "speaker" : "earpiece", "the output override and session category must agree")
    assert.equal(h.audioConfigurations.at(-1).ios.defaultOutput, enabled ? "speaker" : "earpiece")
    const policy = h.automaticPolicies.at(-1)
    assert.equal(policy.deactivateOnStop, true)
    for (const config of [policy.recording, policy.recordingWithoutVoiceProcessing, policy.playout]) {
      assert.equal(config.audioCategory, "playAndRecord", "retain duplex audio required by meeting PiP")
      assert.equal(config.audioCategoryOptions.includes("defaultToSpeaker"), enabled)
      assert.ok(config.audioCategoryOptions.includes("allowBluetooth"))
      assert.ok(config.audioCategoryOptions.includes("allowBluetoothA2DP"))
    }
    assert.equal(policy.recording.audioMode, enabled ? "videoChat" : "voiceChat")
    for (const [recording, processing] of [[false, true], [true, true], [true, false], [false, false]]) {
      h.engineState(recording, processing)
      assert.equal(h.audioRoute(), enabled ? "speaker" : "earpiece", "mute/unmute and playout changes retain the speaker choice")
    }
  }
  h.headset(true)
  await h.media.speaker(false)
  assert.equal(h.audioRoute(), "headset", "speaker off keeps an available headset as the default route")
  h.headset(false)
  assert.equal(h.audioRoute(), "earpiece")
  await h.media.disconnect()
})

test("native: successful Telecom route does not also override it through SDK", async () => {
  const h = await harness("native", { setSpeakerAsync: async () => true })
  await h.media.connect(h.result, () => {})
  await h.media.speaker(true)
  assert.equal(h.events.some(e => e.startsWith("route:")), false)
  await h.media.disconnect()
})

for (const [recording, processing] of [[false, true], [true, true], [true, false]]) {
  test(`iOS speaker-off applies receiver mode for recording=${recording}, voiceProcessing=${processing}`, async () => {
    const h = await harness("native", null, "ios")
    await h.media.connect({ ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: "video" } }, () => {})
    h.engineState(recording, processing)
    await h.media.speaker(false)
    assert.equal(h.appleConfigurations.at(-1).audioMode, recording && processing ? "voiceChat" : "default")
    assert.equal(h.appleConfigurations.at(-1).audioCategoryOptions.includes("defaultToSpeaker"), false)
    assert.equal(h.audioRoute(), "earpiece")
    await h.media.disconnect()
  })
}

test("iOS a pending audio configuration cannot override a newer speaker selection", async () => {
  const h = await harness("native", null, "ios")
  await h.media.connect({ ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: "video" } }, () => {})
  const gate = deferred()
  h.configurationPlans.push(() => gate.promise)
  const older = h.media.speaker(false)
  await flush()
  const newer = h.media.speaker(true)
  await flush()
  assert.equal(h.events.some(event => event.startsWith("route:")), false)
  gate.resolve()
  await Promise.all([older, newer])
  assert.deepEqual(h.events.filter(event => event.startsWith("route:")), ["route:force_speaker"])
  h.engineState(true)
  assert.equal(h.audioRoute(), "speaker")
  assert.equal(h.audioConfigurations.at(-1).ios.defaultOutput, "speaker")
  await h.media.disconnect()
})

test("iOS a delayed meeting route change cannot alter a replacement call", async () => {
  const h = await harness("native", null, "ios")
  const result = { ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: "video" } }
  await h.media.connect(result, () => {})
  const gate = deferred()
  h.configurationPlans.push(() => gate.promise)
  const routing = h.media.speaker(false)
  await flush()
  await h.media.disconnect()
  const connecting = h.media.connect(result, () => {})
  gate.resolve()
  await Promise.all([routing, connecting])
  assert.equal(h.events.some(event => event.startsWith("route:")), false)
  assert.equal(h.audioConfigurations.at(-1).ios.defaultOutput, "speaker")
  h.engineState(true)
  assert.equal(h.audioRoute(), "speaker", "the new video meeting keeps its own default route")
  await h.media.disconnect()
})

test("native: late route failure cannot change the replacement call audio output", async () => {
  let finish!: (result: boolean) => void
  const h = await harness("native", { setSpeakerAsync: () => new Promise(resolve => { finish = resolve }) })
  await h.media.connect(h.result, () => {})
  const routing = h.media.speaker(true)
  await flush()
  await h.media.disconnect()
  await h.media.connect(h.result, () => {})
  finish(false)
  await routing
  assert.equal(h.events.some(e => e.startsWith("route:")), false)
  await h.media.disconnect()
})

test("native: a delayed older route failure cannot override the latest speaker choice", async () => {
  let finish!: (result: boolean) => void
  let requests = 0
  const h = await harness("native", {
    setSpeakerAsync: () => ++requests === 1
      ? new Promise(resolve => { finish = resolve })
      : Promise.resolve(false),
  })
  await h.media.connect(h.result, () => {})
  const older = h.media.speaker(true)
  await h.media.speaker(false)
  finish(false)
  await older
  assert.deepEqual(h.events.filter(e => e.startsWith("route:")), ["route:earpiece"])
  await h.media.disconnect()
})

test("native: routing without an active call does not change system audio", async () => {
  let requests = 0
  const h = await harness("native", { setSpeakerAsync: async () => { requests++; return false } })
  await h.media.speaker(true)
  assert.equal(requests, 0)
  assert.deepEqual(h.events, [])
})

for (const platform of ["native"] as const) {
  test(platform + ": SDK disconnect failure still releases audio focus and allows rejoin", async () => {
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    let stopped=0
    h.rooms[0].localParticipant.trackPublications=new Map([["camera",{track:{stop(){stopped++}}}]])
    h.rooms[0].disconnect = async () => { throw new Error("transport close failed") }
    await assert.rejects(h.media.disconnect(), /transport close failed/)
    assert.equal(stopped,1)
    assert.equal(h.focus.callActive(), false)
    assert.equal(h.media.room, null)
    if (platform === "native") assert.ok(h.events.includes("stop"))
    await h.media.connect(h.result, () => {})
    assert.equal(h.focus.callActive(), true)
    await h.media.disconnect()
  })
}

for (const platform of ["native"] as const) {
  test(platform + ": speaker level updates do not rescan video or redraw unchanged speaker identities", async () => {
    const h=await harness(platform)
    await h.media.connect(h.result,()=>{})
    const room=h.rooms[0], originalValues=room.remoteParticipants.values.bind(room.remoteParticipants)
    let scans=0
    room.remoteParticipants.values=()=>{scans++;return originalValues()}
    const before=h.media.getSnapshot()
    room.activeSpeakers=[{identity:"speaker",audioLevel:0.2}]
    room.emit("ActiveSpeakersChanged")
    assert.equal(h.media.getSnapshot(),before+1)
    room.activeSpeakers=[{identity:"speaker",audioLevel:0.8}]
    room.emit("ActiveSpeakersChanged")
    assert.equal(h.media.getSnapshot(),before+1)
    assert.equal(scans,0)
    room.activeSpeakers=[];room.emit("ActiveSpeakersChanged")
    assert.equal(h.media.getSnapshot(),before+2)
    await h.media.disconnect()
  })
}

for (const platform of ["native"] as const) {
  test(`${platform}: overloaded audio fills all seats without additional metadata`, async t => {
    t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 10000})
    const h = await harness(platform)
    await h.media.connect(h.result, () => {})
    const room = h.rooms[0]
    const peers = Array.from({length: 33}, (_, i) => ({
      identity: `peer-${i}`, videoTrackPublications: new Map(),
      audioTrackPublications: new Map([["mic", {
        source: "microphone", isMuted: false, isDesired: false, isSubscribed: true,
        setSubscribed(value: boolean) { this.isDesired = value },
      }]]),
    }))
    peers.forEach(p => room.remoteParticipants.set(p.identity, p))
    room.emit("TrackPublished")
    t.mock.timers.tick(400)
    room.activeSpeakers = peers.slice(16)
    room.emit("ActiveSpeakersChanged")
    const revision = h.media.getSnapshot()
    for (let i=0; i<8; i++) t.mock.timers.tick(400)
    const selected = peers.filter(p => p.audioTrackPublications.get("mic")!.isDesired)
    assert.equal(selected.length, 16)
    assert.ok(selected.every(p => Number(p.identity.slice(5)) >= 16))
    assert.equal(h.media.getSnapshot(), revision)
    room.activeSpeakers = peers.slice(0, 17)
    room.emit("ActiveSpeakersChanged")
    await h.media.disconnect()
    const after = peers.map(p => p.audioTrackPublications.get("mic")!.isDesired)
    t.mock.timers.tick(10000)
    assert.deepEqual(peers.map(p => p.audioTrackPublications.get("mic")!.isDesired), after)
  })
}

test("Android screen sharing tracks the OS state and stops after leaving during capture", async () => {
  const h = await harness("native");
  const changes: boolean[] = [];
  await h.media.connect(
    h.result,
    () => {},
    undefined,
    (enabled: boolean) => changes.push(enabled),
  );
  assert.equal(h.media.supportsScreenShare(), true);
  await h.media.screen(true);
  assert.equal(h.media.isScreenSharing(), true);
  h.rooms[0].localParticipant.isScreenShareEnabled = false;
  h.rooms[0].emit("LocalTrackUnpublished");
  assert.equal(changes.at(-1), false);
  const gate = deferred();
  h.screenPlans.push(() => gate.promise);
  const pending = h.media.screen(true);
  await flush();
  await h.media.disconnect();
  gate.resolve();
  await pending;
  assert.equal(h.rooms[0].localParticipant.isScreenShareEnabled, false);
  assert.equal(h.media.isScreenSharing(), false);
});

test("Android screen share cancellation is a no-op and capture failures still reject", async () => {
  const h = await harness("native");
  await h.media.connect(h.result, () => {});
  h.screenPlans.push(async () => {
    // MediaStreamError copies the React Native Error's name and message only.
    throw { name: "Error", message: "NotAllowedError" };
  });
  await h.media.screen(true);
  assert.equal(h.media.isScreenSharing(), false);
  h.screenPlans.push(async () => {
    throw new Error("MediaProjection service failed");
  });
  await assert.rejects(h.media.screen(true), /MediaProjection/);
  await h.media.screen(true);
  assert.equal(h.media.isScreenSharing(), true);
  h.screenPlans.push(async () => {
    throw { name: "Error", message: "NotAllowedError" };
  });
  await assert.rejects(h.media.screen(false), { message: "NotAllowedError" });
  await h.media.disconnect();
});

test("iOS does not advertise capture without a configured broadcast extension", async () => {
  const h = await harness("native", null, "ios");
  assert.equal(h.media.supportsScreenShare(), false);
  await assert.rejects(h.media.screen(true), /不支持/);
});

test("native mute bypasses a stalled camera publication on the real audio-focus lease", async () => {
  const h = await harness("native");
  await h.media.connect(h.result, () => {});
  await h.media.microphone(true);
  const gate = deferred();
  h.cameraPlans.push(() => gate.promise);
  const camera = h.media.camera(true);
  await flush();
  assert.equal(h.cameraCalls.length, 1);
  let muted = false;
  const mute = h.media.microphone(false).then(() => {
    muted = true;
  });
  await flush();
  assert.equal(muted, true, "mute must not wait for camera publication");
  assert.ok(
    h.events.some(
      (event) =>
        JSON.parse(event.startsWith("{") ? event : "{}").microphone === false,
    ),
  );
  gate.resolve();
  await Promise.all([camera, mute]);
  await h.media.disconnect();
});

test("native mute cancels a queued microphone enable before it can publish", async () => {
  const h = await harness("native");
  await h.media.connect(h.result, () => {});
  const gate = deferred();
  h.cameraPlans.push(() => gate.promise);
  const camera = h.media.camera(true);
  await flush();
  const enable = h.media.microphone(true);
  await h.media.microphone(false);
  gate.resolve();
  await Promise.all([camera, enable]);
  assert.equal(
    h.events.filter((event) => event.includes('"microphone":true')).length,
    0,
  );
  await h.media.disconnect();
});


test("Android registers a background call task whose lifetime belongs to the native service", async () => {
  const android = await harness("native", null, "android")
  const task = android.backgroundTasks.get("MagicChatOngoingCall")
  assert.ok(task)
  const pending = task()()
  let completed = false
  void pending.then(() => { completed = true })
  await flush()
  assert.equal(completed, false, "the foreground service finishes its native task at call teardown")
  const ios = await harness("native", null, "ios")
  assert.equal(ios.backgroundTasks.size, 0)
})

for (const os of ["android", "ios"]) {
  test(os + ": a replacement media instance waits for the old room and audio cleanup", async () => {
    const h = await harness("native", null, os)
    const result = { ...h.result, snapshot: { ...h.result.snapshot, kind: "meeting", media_mode: "video" } }
    await h.media.connect(result, () => {})
    const gate = deferred()
    h.rooms[0].disconnect = () => gate.promise
    const closing = h.media.disconnect()
    const next = new h.media.constructor()
    let connected = false
    const opening = next.connect(result, () => {}).then(() => { connected = true })
    try {
      await flush()
      assert.equal(connected, false, "the next owner must not start audio before old teardown")
      assert.equal(h.rooms.length, 1)
    } finally {
      gate.resolve()
      await Promise.all([closing, opening])
    }
    const lastStart = h.events.lastIndexOf("start")
    assert.ok(lastStart > h.events.indexOf("stop"))
    assert.equal(h.events.slice(lastStart + 1).some((event) => ["stop", "default-policy", "mute:0"].includes(event)), false)
    assert.equal(h.focus.callActive(), true)
    await next.disconnect()
  })
}

for (const os of ["android", "ios"]) {
  test(os + ": a failed old teardown blocks handoff before a safe retry", async () => {
    const h = await harness("native", null, os)
    await h.media.connect(h.result, () => {})
    const gate = deferred()
    const failure = new Error("old transport close failed")
    h.rooms[0].disconnect = async () => { await gate.promise; throw failure }
    const closing = assert.rejects(h.media.disconnect(), (error) => error === failure)
    const next = new h.media.constructor()
    const opening = assert.rejects(next.connect(h.result, () => {}), (error) => error === failure)
    await flush()
    assert.equal(h.rooms.length, 1)
    gate.resolve()
    await Promise.all([closing, opening])
    assert.equal(h.focus.callActive(), false)
    await next.connect(h.result, () => {})
    assert.equal(h.rooms.length, 2)
    assert.equal(h.focus.callActive(), true)
    await next.disconnect()
  })
}
