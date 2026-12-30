import type { ChatTarget } from "../../../shared/sdk-compose"
import type { SdkMediaBridge, VoiceTranscript } from "../../../shared/sdk-media"
import pcmUrl from "./voice-pcm.js?url&no-inline"

export type Transcript = Pick<VoiceTranscript, "state" | "text">

// 和 MediaRecorder 共用一条音轨。转录不可用时只关闭 PCM 分支，不中断语音录制。
export async function captureTranscript(
  api: SdkMediaBridge,
  target: ChatTarget,
  token: string,
  stream: MediaStream,
  signal: AbortSignal,
  update: (result: Transcript) => void,
) {
  let context: AudioContext | undefined
  let node: AudioWorkletNode | undefined
  let timer: number | undefined
  let closed = false
  let text = ""
  const session = { ...target, token }
  const unsubscribe = api.onTranscript((event) => {
    if (closed || event.token !== token) return
    if (event.state !== "failed") text = event.text
    update({ state: event.state, text })
    if (event.state !== "partial") close()
  })
  function releaseAudio() {
    window.clearTimeout(timer)
    node?.port.close()
    node?.disconnect()
    node = undefined
    void context?.close().catch(() => {})
    context = undefined
  }
  function close() {
    if (closed) return
    closed = true
    releaseAudio()
    unsubscribe()
    signal.removeEventListener("abort", close)
    void api.voiceStream({ ...session, action: "close" }).catch(() => {})
  }
  function fail() {
    if (closed) return
    update({ state: "failed", text })
    close()
  }
  signal.addEventListener("abort", close, { once: true })
  try {
    context = new AudioContext({ sampleRate: 16000 })
    await context.audioWorklet.addModule(pcmUrl)
    if (closed) return
    if (context.state === "suspended") await context.resume()
    if (closed) return
    node = new AudioWorkletNode(context, "voice-pcm", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    })
    node.onprocessorerror = fail
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
      if (closed) return
      if (data === null) releaseAudio()
      void api
        .voiceStream(
          data === null
            ? { ...session, action: "commit" }
            : { ...session, action: "audio", pcm: data },
        )
        .then((result) => {
          if (!result.ok) fail()
        }, fail)
    }
    context.createMediaStreamSource(stream).connect(node)
    return () => {
      if (!node) return
      // 先送不足 100 ms 的尾帧，再提交；不等待服务端返回即可试听。
      timer = window.setTimeout(fail, 1500)
      node.port.postMessage("flush")
    }
  } catch {
    fail()
  }
}
