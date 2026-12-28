import { parentPort, workerData } from 'node:worker_threads'
import { readFile } from 'node:fs/promises'
import WebSocketNode from 'ws'
import { runEngine, type Frame } from './runtime.js'
import { openNodeDatabase } from './desktop/database.js'
import { nodeFiles } from './desktop/files.js'
import { network } from './common/network.js'
import { serveSpeech } from './desktop/speech.js'
import { serveApplication, type ApplicationRequest } from './desktop/application.js'
import type { MessagePort } from 'node:worker_threads'
const port = parentPort!
const send = (f: Frame) => port.postMessage(f)
const { target, session, directory, key } = workerData
let serial = 0
const saves = new Map<number, { resolve: () => void; reject: (e: Error) => void }>()
const transport = network(
  target,
  {
    session,
    onSession: (value) =>
      new Promise<void>((resolve, reject) => {
        const id = ++serial
        saves.set(id, { resolve, reject })
        send({ t: 'session', id, value })
      }),
  },
  (url, token) => {
    return new WebSocketNode(url, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      handshakeTimeout: 15000,
    }) as unknown as WebSocket
  },
)
const engine = await runEngine(
  await readFile(new URL('../core.wasm', import.meta.url)),
  {
    ...transport,
    device: 'desktop',
    serverUrl: target.serverUrl,
    db: openNodeDatabase(directory, key),
    files: await nodeFiles(directory, key),
  },
  send,
)
port.on('message', (frame: Frame & { port?: MessagePort }) => {
  if (frame.t === 'application' && frame.port && workerData.application) {
    void serveApplication(frame.port, frame.args as ApplicationRequest, transport.request,
      error => engine.input({ t: 'disconnect', error }))
    return
  }
  if (frame.t === 'speech' && frame.port) {
    void serveSpeech(frame.port, transport.openSpeech)
    return
  }
  if (frame.t === 'sessionSaved') {
    const save = saves.get(frame.id!)
    saves.delete(frame.id!)
    if (frame.error) save?.reject(new Error('storage'))
    else save?.resolve()
    return
  }
  if (frame.t === 'stop') {
    // 保留本账号写锁，直到安全存储已确认最后一轮凭据更新。
    void transport.drain().then(
      () => {
        engine.close()
        send({ t: 'closed' })
      },
      () => {
        engine.close()
        send({ t: 'closed', error: 'storage' })
      },
    )
    return
  }
  engine.input(frame)
})
send({ t: 'ready' })
