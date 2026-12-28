import assert from "node:assert/strict"
import test from "node:test"

import { SpeechSession } from "../../sdk/typescript/portable/speech.ts"

test("waits for ready then sends PCM followed by one commit", async () => {
  const socket = new MockSocket()
  const client = new SpeechSession({open:()=>socket as unknown as WebSocket},new AbortController().signal,{})
  let connected = false
  const connecting = client.connect().then(() => {
    connected = true
  })

  await Promise.resolve()
  assert.equal(connected, false)
  socket.emit({ type: "ready" })
  await connecting

  const audio = new Uint8Array([1, 0, 2, 0]).buffer
  client.sendAudio(audio)
  client.commit()

  assert.deepEqual(socket.sent, [audio, JSON.stringify({ type: "commit" })])
  assert.equal(client.getState(), "committed")
  assert.throws(() => client.commit(), /不能重复提交/)
  client.close()
})

test("publishes transcript snapshots and completes cleanly", async () => {
  const socket = new MockSocket()
  const transcripts: string[] = []
  const completed: string[] = []
  const client = new SpeechSession({open:()=>socket as unknown as WebSocket},new AbortController().signal,{
    onCompleted: (text) => completed.push(text),
    onTranscript: (text) => transcripts.push(text),
  })

  const connecting = client.connect()
  socket.emit({ type: "ready" })
  await connecting
  socket.emit({ text: "正在", type: "transcript" })
  socket.emit({ text: "正在识别", type: "transcript" })
  socket.emit({ text: "识别完成", type: "completed" })

  assert.deepEqual(transcripts, ["正在", "正在识别"])
  assert.deepEqual(completed, ["识别完成"])
  assert.equal(client.getState(), "completed")
  assert.equal(socket.closed, true)
})

test("reports server errors and releases the socket", async () => {
  const socket = new MockSocket()
  const errors: string[] = []
  const client = new SpeechSession({open:()=>socket as unknown as WebSocket},new AbortController().signal,{
    onError: (message) => errors.push(message),
  })

  const connecting = client.connect()
  socket.emit({ message: "上游失败", type: "error" })

  await assert.rejects(connecting, /上游失败/)
  assert.deepEqual(errors, ["上游失败"])
  assert.equal(client.getState(), "failed")
  assert.equal(socket.closed, true)
})

test("账号失效时关闭当前转写，不能重开已结束的通道", async () => {
  const account = new AbortController()
  const socket = new MockSocket()
  const stream = new SpeechSession({ open: () => socket as unknown as WebSocket }, account.signal, {})
  const ready = stream.connect()
  account.abort()
  await assert.rejects(ready, /已关闭/)
  assert.equal(socket.closed, true)
  await assert.rejects(stream.connect(), /已关闭/)
})

class MockSocket {
  binaryType: BinaryType = "blob"
  bufferedAmount = 0
  closed = false
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  readyState = 1
  sent: (string | ArrayBuffer)[] = []

  close() {
    this.closed = true
    this.readyState = 3
    this.onclose?.({} as CloseEvent)
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data)
  }

  emit(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent)
  }
}
