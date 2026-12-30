import assert from "node:assert/strict"
import { test } from "node:test"
import { voiceTranscription } from "../src/main/sdk/voice-transcription.ts"
import type { WriteSource } from "../src/main/sdk/chat-writer.ts"
import type { VoiceTranscript } from "../src/shared/sdk-media.ts"

const target = { targetId: "A", viewId: "v", conversationId: "chat", requestId: "r" }
function fixture() {
  const controller = new AbortController()
  const events: VoiceTranscript[] = []
  const calls: (number | string)[] = []
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((success, failure) => {
    resolve = success
    reject = failure
  })
  const connection = { promise, resolve, reject }
  let callbacks: Parameters<WriteSource["speech"]["create"]>[0] = {}
  const voice = voiceTranscription(
    {
      available: true,
      create(handlers) {
        callbacks = handlers
        return {
          connect() {
            calls.push("连接")
            return connection.promise
          },
          sendAudio(frame) {
            calls.push(new Int16Array(frame)[0])
          },
          commit() {
            calls.push("提交")
          },
          close() {
            calls.push("关闭")
          },
          getState: () => "recognizing",
        }
      },
    },
    controller.signal,
    (event) => events.push(event),
  )
  const session = { ...target, token: voice.token }
  const audio = (n: number) =>
    voice.handle({ ...session, action: "audio", pcm: Int16Array.of(n).buffer })
  const commit = () => voice.handle({ ...session, action: "commit" })
  return {
    voice,
    session,
    controller,
    audio,
    commit,
    connection,
    calls,
    events,
    callbacks: () => callbacks,
  }
}

test("转录按顺序交付连接前的音频和尾帧，只提交一次，最终结果后忽略迟到的中间结果", async () => {
  const { voice, session, audio, commit, connection, calls, events, callbacks } = fixture()
  await assert.rejects(voice.handle({ ...session, token: "过期", action: "close" }))
  assert.deepEqual(calls, [])
  const first = audio(10),
    last = audio(20),
    done = commit()
  assert.deepEqual(calls, ["连接"])
  connection.resolve()
  await Promise.all([first, last, done])
  await assert.rejects(commit())
  callbacks().onTranscript?.("明天")
  callbacks().onCompleted?.("明天开会")
  callbacks().onTranscript?.("旧结果")
  assert.deepEqual(calls, ["连接", 10, 20, "提交", "关闭"])
  assert.deepEqual(events, [
    { token: session.token, state: "partial", text: "明天" },
    { token: session.token, state: "completed", text: "明天开会" },
  ])
})

test("取消录音或切换会话时关闭识别流，连接完成后不能送出音频或回填文字", async () => {
  for (const cancel of [true, false]) {
    const { voice, session, controller, audio, connection, calls, events, callbacks } = fixture()
    const pending = audio(1)
    if (cancel) await voice.handle({ ...session, action: "close" })
    else controller.abort()
    connection.resolve()
    await pending
    callbacks().onCompleted?.("过期结果")
    assert.deepEqual(events, [])
    assert.deepEqual(calls, ["连接", "关闭"])
    await assert.rejects(audio(2))
  }
})

test("异常 PCM 与转录连接失败只终止本次识别，不转发服务端错误或重传音频", async () => {
  for (const size of [0, 3, 65538, 2]) {
    const { voice, session, connection, calls, events } = fixture()
    const pending = voice.handle({ ...session, action: "audio", pcm: new ArrayBuffer(size) })
    if (size === 2) connection.reject(Error("内部错误"))
    await pending
    assert.deepEqual(calls, size === 2 ? ["连接", "关闭"] : [])
    assert.deepEqual(events, [{ token: session.token, state: "failed", text: "" }])
  }
})
