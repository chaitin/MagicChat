import { MessageChannel, type MessagePort, type Worker } from 'node:worker_threads'
import type WebSocketNode from 'ws'
import type { SpeechSocket } from '../../typescript/portable/speech.js'

// 专用端口仅传 PCM、提交指令和转写事件；令牌与轮换逻辑始终留在原账号 Worker。
export function desktopSpeechSocket(worker: Worker): SpeechSocket {
  const { port1: port, port2 } = new MessageChannel()
  let active = true,
    queued = 0
  const connection: SpeechSocket = {
    onmessage: null,
    onerror: null,
    onclose: null,
    get readyState() {
      return active ? 1 : 3
    },
    get bufferedAmount() {
      return queued
    },
    send(data) {
      if (!active) throw Error('closed')
      if (data instanceof ArrayBuffer) queued += data.byteLength
      port.postMessage(data)
    },
    close() {
      active = false
      port.close()
    },
  }
  port.on('message', (value) => {
    if (!active) return
    if (typeof value === 'number') queued = Math.max(0, queued - value)
    else if (typeof value === 'string')
      connection.onmessage?.call(connection as WebSocket, { data: value } as MessageEvent)
  })
  port.on('close', () => {
    if (!active) return
    active = false
    connection.onclose?.call(connection as WebSocket, {} as CloseEvent)
  })
  try {
    worker.postMessage({ t: 'speech', port: port2 }, [port2])
  } catch (error) {
    port.close()
    port2.close()
    throw error
  }
  return connection
}

export async function serveSpeech(port: MessagePort, connect: (signal: AbortSignal) => Promise<WebSocket>) {
  const abort = new AbortController()
  let socket: WebSocketNode | undefined
  port.on('close', () => {
    abort.abort()
    socket?.close()
  })
  try {
    socket = (await connect(abort.signal)) as unknown as WebSocketNode
    socket.on('error', () => port.close())
    socket.on('close', () => port.close())
    if (abort.signal.aborted) {
      socket.close()
      return
    }
    socket.on('message', (data, binary) => {
      if (binary) port.close()
      else port.postMessage(data.toString())
    })
    port.on('message', (data) => {
      if (!socket || socket.readyState !== 1 || abort.signal.aborted) return port.close()
      const pcm = data instanceof ArrayBuffer
      if (!pcm && data !== '{"type":"commit"}') return port.close()
      socket.send(data, { binary: pcm }, (error) => {
        if (error) port.close()
        else if (pcm) port.postMessage(data.byteLength)
      })
    })
  } catch {
    port.close()
  }
}
