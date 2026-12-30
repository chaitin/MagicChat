import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWebClient } from '../dist/hosts/web/client.js'
import { webSpeech } from '../dist/hosts/web/speech.js'

async function scenario(t) {
  const opened = []
  class Socket {
    static OPEN = 1
    readyState = 1
    bufferedAmount = 0
    sent = []
    constructor(url) {
      this.url = url
      opened.push(this)
    }
    close() {
      this.readyState = 3
    }
    send(data) {
      this.sent.push(data)
    }
    emit(event) {
      this.onmessage?.({ data: JSON.stringify(event) })
    }
  }
  const previous = globalThis.WebSocket
  globalThis.WebSocket = Socket
  t.after(() => {
    globalThis.WebSocket = previous
  })
  const identity = { userId: 'alice' }
  const target = { ...identity, serverId: 'web', serverUrl: 'https://example.test' }
  let emit
  const client = await createWebClient(
    target,
    async (account, receive) => {
      emit = (event) => receive({ t: 'event', ...event })
      return {
        speech: webSpeech(account, async () => identity),
        post(frame) {
          receive({ t: 'reply', id: frame.id, value: null })
        },
        close() {},
      }
    },
    true,
  )
  await client.start()
  t.after(() => client.close())
  const events = []
  const stream = client.speech.create({
    onTranscript: (text) => events.push(text),
    onCompleted: (text) => events.push(text),
    onError: (text) => events.push(text),
  })
  return { client, stream, identity, opened, events, emit }
}

async function open(s) {
  const connecting = s.stream.connect()
  await new Promise((resolve) => setImmediate(resolve))
  const socket = s.opened[0]
  assert.equal(socket.url, 'wss://example.test/api/client/asr/realtime')
  socket.onopen()
  socket.emit({ type: 'ready' })
  await connecting
  return socket
}

test('身份确认后按序传 PCM，只提交一次并交付转写快照', async (t) => {
  const s = await scenario(t)
  const audio = new Uint8Array([1, 0, 2, 0]).buffer
  assert.throws(() => s.stream.sendAudio(audio), /尚未准备/)
  const socket = await open(s)
  s.stream.sendAudio(audio)
  s.stream.commit()
  assert.throws(() => s.stream.commit(), /不能重复提交/)
  assert.deepEqual(socket.sent, [audio, JSON.stringify({ type: 'commit' })])
  for (const text of ['正在', '正在识别']) socket.emit({ type: 'transcript', text })
  socket.emit({ type: 'completed', text: '识别完成' })
  await Promise.resolve()
  assert.deepEqual(s.events, ['正在', '正在识别', '识别完成'])
  assert.equal(socket.readyState, 3)
})

test('握手期间 Cookie 换号，即便收到了 ready 也不接受音频', async (t) => {
  const s = await scenario(t)
  const connecting = s.stream.connect()
  await new Promise((resolve) => setImmediate(resolve))
  s.identity.userId = 'other'
  const [socket] = s.opened
  socket.onopen()
  socket.emit({ type: 'ready' })
  await assert.rejects(connecting, /身份校验/)
  assert.equal(socket.readyState, 3)
  assert.deepEqual(socket.sent, [])
})

test('上游失败立即释放通道，不重复上报', async (t) => {
  const s = await scenario(t)
  const socket = await open(s)
  socket.emit({ type: 'error', message: '上游失败' })
  await Promise.resolve()
  assert.deepEqual(s.events, ['上游失败'])
  assert.equal(socket.readyState, 3)
})

for (const reason of ['offline', 'logout', 'close', 'auth.expired', 'worker_failure']) {
  test('关闭转写并拒收迟到结果：' + reason, async (t) => {
    const s = await scenario(t)
    const socket = await open(s)
    socket.emit({ type: 'completed', text: '迟到' })
    if (reason === 'offline') await s.client.setOnline(false)
    else if (reason === 'auth.expired') s.emit({ name: reason })
    else if (reason === 'worker_failure') s.emit({ t: 'fatal', error: reason })
    else await s.client[reason]()
    assert.equal(socket.readyState, 3)
    assert.deepEqual(s.events, ['语音识别连接已关闭'])
    await assert.rejects(s.client.speech.create({}).connect())
    assert.equal(s.opened.length, 1)
  })
}

test('背压期间复用同一块 PCM，队列仍按采集顺序发送独立快照', async (t) => {
  const s = await scenario(t)
  const socket = await open(s)
  socket.bufferedAmount = 300000
  const pcm = new Uint8Array([1, 0])
  s.stream.sendAudio(pcm.buffer)
  pcm[0] = 2
  s.stream.sendAudio(pcm.buffer)
  pcm[0] = 3
  socket.bufferedAmount = 0
  s.stream.commit()
  assert.deepEqual(
    socket.sent.slice(0, 2).map((buffer) => new Uint8Array(buffer)[0]),
    [1, 2],
  )
  assert.equal(socket.sent[2], JSON.stringify({ type: 'commit' }))
})
