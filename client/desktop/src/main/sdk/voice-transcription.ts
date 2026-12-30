import { randomUUID } from "node:crypto"
import type { VoiceStreamInput, VoiceTranscript } from "../../shared/sdk-media.ts"
import type { WriteSource } from "./chat-writer.ts"
import { gone } from "./media-index.ts"

// 一次麦克风授权对应一个会话。只有收到首帧才连接当前账号的 SDK，不保存或重传 PCM。
export function voiceTranscription(
  speech: WriteSource["speech"],
  signal: AbortSignal,
  notify: (event: VoiceTranscript) => void,
) {
  const token = randomUUID()
  let stream: ReturnType<typeof speech.create> | undefined
  let ready: Promise<void> | undefined
  let closed = false,
    committed = false,
    bytes = 0,
    frames = 0
  const timer = setTimeout(fail, 90_000)
  timer.unref()
  signal.addEventListener("abort", close, { once: true })
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener("abort", close)
    stream?.close()
    stream = undefined
  }
  function publish(state: VoiceTranscript["state"], text: string) {
    if (closed || signal.aborted) return
    if (state !== "partial") close()
    notify({ token, state, text: text.slice(0, 100000) })
  }
  function fail() {
    publish("failed", "")
  }
  return {
    token,
    signal,
    close,
    async handle(input: VoiceStreamInput) {
      if (token !== input.token || signal.aborted) throw gone()
      if (input.action === "close") return close()
      if (closed || committed) throw gone()
      try {
        if (input.action === "audio") {
          const { pcm } = input
          if (
            !(pcm instanceof ArrayBuffer) ||
            !pcm.byteLength ||
            pcm.byteLength % 2 ||
            pcm.byteLength > 65536 ||
            (bytes += pcm.byteLength) > 2 * 1024 ** 2 ||
            ++frames > 700
          )
            throw gone()
          if (!ready) {
            if (!speech.available) throw gone()
            stream = speech.create({
              onTranscript: (text) => publish("partial", text),
              onCompleted: (text) => publish("completed", text),
              onError: fail,
            })
            ready = stream.connect()
          }
          // 同一次连接的等待者按收到帧的顺序恢复，末帧之后才允许提交。
          await ready
          if (!closed) stream?.sendAudio(pcm)
        } else if (input.action === "commit" && ready) {
          committed = true
          await ready
          if (!closed) stream?.commit()
        } else throw gone()
      } catch {
        fail()
      }
    },
  }
}
