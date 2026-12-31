import { AudioFocusManager } from "../src/domain/audio/audio-focus.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test, { type TestContext } from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as gestures from "../src/features/conversation/voice/voice-gesture.ts"

const voice = "../src/features/conversation/voice/"
function compile(file: string) {
  return ts.transpileModule(readFileSync(new URL(voice + file, import.meta.url), "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
}
const recorderCode = compile("use-voice-message-recorder.ts")
const composerCode = compile("use-composer-voice.ts")
const buttonCode = compile("voice-record-button.tsx")
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

// 运行实际录音 Hook；只模拟麦克风、文件、识别服务和 React 生命周期。
function fixture(t: TestContext, granted = true) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 })
  const slots: any[] = []
  let cursor = 0
  const react = {
    useRef(value: unknown) { return slots[cursor++] ??= { current: value } },
    useState(value: unknown) {
      const index = cursor++
      if (!(index in slots)) slots[index] = value
      return [slots[index], (next: unknown) => { slots[index] = next }]
    },
    useCallback(fn: Function, deps: unknown[]) {
      const index = cursor++
      if (!slots[index] || deps.some((v, i) => slots[index].deps[i] !== v)) slots[index] = { deps, fn }
      return slots[index].fn
    },
    useEffect(fn: Function, deps: unknown[]) {
      const index = cursor++
      if (!slots[index] || deps?.some((v, i) => slots[index].deps[i] !== v)) {
        slots[index]?.cleanup?.()
        slots[index] = { deps, cleanup: fn() }
      }
    },
  }
  const files = new Set<string>()
  let sequence = 0
  const mic = {
    uri: "", recording: false, prepared: false,
    async prepareToRecordAsync() { this.prepared = true },
    record() { this.recording = true; this.uri = "file:///mock-" + ++sequence; files.add(this.uri) },
    async stop() { this.recording = false; this.prepared = false },
    getStatus() { return { canRecord: this.prepared, isRecording: this.recording, durationMillis: 0 } },
  }
  const stream = { start() {}, stop() {} }
  const sockets: FakeASR[] = []
  class FakeASR {
    events: { onTranscript(text: string): void; onCompleted(text: string): void; onError(text: string): void }
    constructor(events: FakeASR["events"]) { this.events = events; sockets.push(this) }
    closed = false
    async connect() {}
    commit() {}
    close() { this.closed = true }
  }
  const sent: { durationMS: number; transcript?: string }[] = []
  const drafts: string[] = [], notices: string[] = []
  let background: ((state: string) => void) | undefined
  let permissionRequests = 0
  const modules: Record<string, unknown> = {
    "@/domain/audio/audio-focus": { audioFocus: new AudioFocusManager() },
    react: { ...react, useLayoutEffect: react.useEffect },
    "react/jsx-runtime": { jsx: (type: unknown, props: object) => ({ type, props }) },
    "./voice-gesture": gestures,
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 24 }) },
    "@/components/mi-sans-text": { Text: "Text" },
    "@/xgui": {
      useXGUITheme: () => ({ colors: {} }),
      useXGUIToast: () => ({ show: ({ message }: { message: string }) => notices.push(message) }),
    },
    "expo-haptics": { impactAsync: async () => {}, ImpactFeedbackStyle: {} },
    "expo-audio": {
      AudioQuality: {}, IOSOutputFormat: {}, useAudioRecorder: () => mic, useAudioStream: () => ({ stream }),
      getRecordingPermissionsAsync: async () => ({ granted, canAskAgain: true }),
      async requestRecordingPermissionsAsync() {
        permissionRequests++
        // Android 的权限 Activity 即使立即返回，也可能中断按下时的前台状态。
        background?.("background")
        granted = true
        return { granted }
      },
      setAudioModeAsync: async () => {},
    },
    "expo-file-system": { File: class {
      uri: string
      constructor(uri: string) { this.uri = uri }
      size = 100
      get exists() { return files.has(this.uri) }
      delete() { files.delete(this.uri) }
    } },
    "react-native": {
      AppState: {
        currentState: "active",
        addEventListener(_: string, callback: (state: string) => void) {
          background = callback
          return { remove() { background = undefined } }
        },
      },
      View: "View", StyleSheet: { create: (v: object) => v }, Platform: { OS: "android", Version: 35 },
    },
    "@/domain/audio/pcm-audio": {},
    "@/domain/audio/voice-recording-format": { getVoiceRecordingFormat: () => ({ extension: ".m4a", mimeType: "audio/mp4" }) },
    "@/features/conversation/voice/voice-message-player-state": { stopActiveVoicePlayback() {} },
  }
  function load(code: string) {
    const api: Record<string, Function> = {}
    runInNewContext(code, { exports: api, require: (id: string) => modules[id], Date, setTimeout, clearTimeout, Error })
    return api
  }
  modules["@/features/conversation/voice/use-voice-message-recorder"] = load(recorderCode)
  const { useComposerVoice: renderVoice } = load(composerCode)
  const { VoiceRecordButton } = load(buttonCode)
  function render(suspended = false) {
    cursor = 0
    const state = renderVoice({
      suspended, initialVoiceMode: true, disabled: false, transcriptionEnabled: true,
      speech: { available: true, create: (handlers: FakeASR["events"]) => new FakeASR(handlers) },
      onTranscriptReady: (text: string) => drafts.push(text),
      onSendVoice: async (recording: { durationMS: number; transcript?: string; cleanup: () => void }) => {
        sent.push(recording)
        recording.cleanup()
        return true
      },
    })
    const button = VoiceRecordButton({
      screenWidth: 360, screenHeight: 800, disabled: suspended, status: state.status,
      transcriptionEnabled: true, waitingForText: state.waitingForText,
      onPressIn: state.pressIn, onMove: state.move, onRelease: state.release,
    })
    return { ...state, ...button.props }
  }
  t.after(() => { for (const slot of slots) slot?.cleanup?.() })
  const event = (pageX: number, pageY: number) => ({ nativeEvent: { identifier: "finger", pageX, pageY, touches: [{}] } })
  async function hold(ms = 900) {
    render().onResponderGrant(event(180, 750))
    await tick()
    t.mock.timers.tick(ms)
  }
  return { render, sockets, files, sent, drafts, notices, hold, event, background: () => background?.("background"), advance: (ms: number) => t.mock.timers.tick(ms), permissionRequests: () => permissionRequests }
}

test("已有麦克风权限时连续按住说话不再触发权限窗口，浮层保持到松手", async t => {
  const { render, hold, sockets, event, sent, permissionRequests } = fixture(t)
  for (let i = 0; i < 2; i++) {
    await hold()
    assert.equal(permissionRequests(), 0)
    assert.equal(render().status, "recording")
    assert.equal(render().target, "voice")
    sockets[i].events.onTranscript("录音中")
    assert.equal(render().transcript, "录音中")
    assert.equal(render().target, "voice")
    render().onResponderRelease(event(60, 635))
    await tick()
    assert.equal(render().target, null)
  }
  assert.equal(sent.length, 0)
})

test("首次授权中断手势时不自动开麦，重新按住能正常录音", async t => {
  const { render, hold, sockets, event, sent, permissionRequests } = fixture(t, false)
  await hold()
  assert.equal(permissionRequests(), 1)
  assert.equal(sockets.length, 0)
  assert.equal(render().target, null)
  render().onResponderRelease(event(180, 750))
  await hold()
  assert.equal(permissionRequests(), 1)
  assert.equal(render().target, "voice")
  assert.equal(render().status, "recording")
  render().onResponderTerminate()
  await tick()
  assert.equal(sent.length, 0)
})

test("松手发语音只等最终转写 500 毫秒，迟到的结果不能写回下一段录音", async t => {
  const { render, sockets, advance, hold, sent, event } = fixture(t)
  await hold()
  sockets[0].events.onTranscript("临时识别")
  render().onResponderRelease(event(180, 750))
  assert.equal(render().target, null)
  await tick()
  advance(499)
  await tick()
  assert.equal(sent.length, 0)
  advance(1)
  await tick()
  assert.equal(sent[0].durationMS, 900)
  assert.equal(sent[0].transcript, undefined)
  assert.equal(sockets[0].closed, true)
  await hold()
  render().onResponderMove(event(80, 635))
  assert.equal(render().target, "cancel")
  render().onResponderRelease(event(180, 750))
  await tick()
  sockets[0].events.onCompleted("上一段迟到结果")
  assert.equal(sent.length, 1)
  advance(80)
  sockets[1].events.onCompleted("最终识别")
  await tick()
  assert.equal(sent[1].transcript, "最终识别")
  advance(500)
  assert.equal(sent.length, 2)
})

test("滑到转文字等待完整结果，只回填编辑框，不发送消息", async t => {
  const { render, hold, sockets, files, advance, event, drafts, sent } = fixture(t)
  await hold()
  render().onResponderMove(event(280, 635))
  assert.equal(render().target, "text")
  render().onResponderRelease(event(280, 635))
  await tick()
  advance(800)
  assert.equal(render().waitingForText, true)
  assert.deepEqual(drafts, [])
  sockets[0].events.onCompleted("转成草稿")
  await tick()
  assert.deepEqual(drafts, ["转成草稿"])
  assert.equal(render().mode, false)
  assert.equal(sent.length, 0)
  assert.equal(files.size, 0)
})

test("取消、系统夺走触摸、退到后台或等待时离开页面都不发送", async t => {
  const { render, hold, sockets, files, advance, event, sent, drafts, background } = fixture(t)
  for (const cause of ["cancel", "interrupt", "background", "leave"]) {
    await hold()
    if (cause === "cancel") render().onResponderRelease(event(60, 635))
    if (cause === "interrupt") render().onResponderTerminate()
    if (cause === "background") background()
    if (cause === "leave") {
      render().onResponderRelease(event(160, 750))
      await tick()
      render(true)
    }
    render().onResponderRelease(event(160, 750))
    sockets.at(-1)!.events.onCompleted("已取消")
    advance(1000)
    await tick()
    assert.equal(files.size, 0, cause)
    assert.equal(sent.length, 0, cause)
    assert.equal(drafts.length, 0, cause)
  }
})

test("语音识别失败不影响直接发语音；选择转文字失败绝不改发原音", async t => {
  const { render, hold, sockets, event, sent, drafts, notices } = fixture(t)
  await hold()
  sockets[0].events.onError("识别失败")
  render().onResponderRelease(event(180, 750))
  await tick()
  assert.equal(sent.length, 1)
  await hold()
  render().onResponderRelease(event(280, 635))
  sockets[1].events.onError("识别失败")
  await tick()
  assert.equal(sent.length, 1)
  assert.deepEqual(drafts, [])
  assert.match(notices.at(-1)!, /转写/)
})

test("轻触不发送，到时长上限停止录音但必须等松手决定去向", async t => {
  const { render, hold, sockets, files, event, sent, notices } = fixture(t)
  await hold(200)
  render().onResponderRelease(event(180, 750))
  await tick()
  assert.match(notices.at(-1)!, /太短/)
  await hold(60_000)
  sockets[1].events.onCompleted("到上限")
  await tick()
  assert.equal(sent.length, 0)
  render().onResponderRelease(event(80, 635))
  await tick()
  assert.equal(sent.length, 0)
  assert.equal(files.size, 0)
})
