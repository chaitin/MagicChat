export type ASRRealtimeState = 'connecting' | 'recognizing' | 'committed' | 'completed' | 'failed'

export type SpeechHandlers = {
  onCompleted?: (text: string) => void
  onError?: (message: string) => void
  onTranscript?: (text: string) => void
}

type ASRServerEvent = {
  type?: 'ready' | 'transcript' | 'completed' | 'error'
  text?: string
  message?: string
}

const backpressureThresholdBytes = 256 * 1024
const maxQueuedAudioBytes = 2 * 1024 * 1024

export type SpeechSocket = Pick<
  WebSocket,
  'bufferedAmount' | 'send' | 'close' | 'onmessage' | 'onerror' | 'onclose' | 'readyState'
> &
  Partial<Pick<WebSocket, 'onopen'>>
export type SpeechTransport = {
  open: () => SpeechSocket
  verify?: (signal: AbortSignal) => Promise<void>
}
export interface SpeechStream {
  connect(): Promise<void>
  sendAudio(audio: ArrayBuffer): void
  commit(): void
  close(): void
  getState(): ASRRealtimeState
}
export interface SpeechAPI {
  readonly available: boolean
  create(handlers: SpeechHandlers): SpeechStream
}

// 负责单次转写的协议与有界缓冲，Host 只建立已认证的二进制传输。
export class SpeechSession implements SpeechStream {
  private readonly abort = new AbortController()
  private readonly stop = () => this.fail('语音识别连接已关闭')
  private timeout?: ReturnType<typeof setTimeout>
  private audioQueue: ArrayBuffer[] = []
  private commitRequested = false
  private connectReject: ((error: Error) => void) | null = null
  private connectResolve: (() => void) | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private queuedAudioBytes = 0
  private socket: SpeechSocket | null = null
  private state: ASRRealtimeState = 'failed'

  private readonly transport: SpeechTransport
  private readonly lifetime: AbortSignal
  private readonly handlers: SpeechHandlers
  constructor(transport: SpeechTransport, lifetime: AbortSignal, handlers: SpeechHandlers) {
    this.transport = transport
    this.lifetime = lifetime
    this.handlers = handlers
  }

  connect() {
    if (this.lifetime.aborted || this.abort.signal.aborted)
      return Promise.reject(new Error('语音识别连接已关闭'))
    if (this.state !== 'failed') {
      return Promise.reject(new Error('语音识别连接已经建立'))
    }
    this.state = 'connecting'
    return new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve
      this.connectReject = reject
      this.lifetime.addEventListener('abort', this.stop, { once: true })
      this.timeout = setTimeout(() => this.fail('语音识别连接超时'), 10000)
      void this.open().catch(() => this.fail('无法连接语音识别服务'))
    })
  }

  private async open() {
    const { signal } = this.abort
    const { verify } = this.transport
    if (verify) await verify(signal)
    if (signal.aborted) return
    const socket = (this.socket = this.transport.open())
    // 同源 Cookie 可能在连接握手期间变化，复核前不交付 ready，也不发 PCM。
    let verified: Promise<void> | undefined
    if (verify)
      socket.onopen = () => {
        verified = verify(signal)
        void verified.catch(() => this.fail('语音识别身份校验失败'))
      }
    socket.onmessage = (event) => {
      if (!verify) {
        if (!signal.aborted) this.handleMessage(event.data)
        return
      }
      void verified?.then(
        () => {
          if (!signal.aborted) this.handleMessage(event.data)
        },
        () => {},
      )
    }
    socket.onerror = socket.onclose = () => this.fail('语音识别连接已断开')
  }

  sendAudio(audio: ArrayBuffer) {
    if (this.state !== 'recognizing' || !this.socket) {
      throw new Error('语音识别尚未准备好')
    }
    if (
      !(audio instanceof ArrayBuffer) ||
      audio.byteLength === 0 ||
      audio.byteLength > 65536 ||
      audio.byteLength % 2 !== 0
    ) {
      throw new Error('语音数据格式错误')
    }
    if (this.audioQueue.length > 0 || this.socket.bufferedAmount > backpressureThresholdBytes) {
      this.enqueueAudio(audio)
      this.scheduleFlush()
      return
    }
    this.socket.send(audio)
  }

  commit() {
    if (this.state !== 'recognizing' || !this.socket || this.commitRequested) {
      throw new Error('语音识别不能重复提交')
    }
    this.state = 'committed'
    this.timeout = setTimeout(() => this.fail('语音识别响应超时'), 15000)
    this.commitRequested = true
    this.flushQueue()
  }

  close() {
    this.lifetime.removeEventListener('abort', this.stop)
    this.abort.abort()
    clearTimeout(this.timeout)
    this.clearFlushTimer()
    const socket = this.socket
    this.socket = null
    this.audioQueue = []
    this.queuedAudioBytes = 0
    if (this.state === 'connecting') {
      this.connectReject?.(new Error('语音识别连接已关闭'))
      this.clearConnectPromise()
    }
    if (this.state !== 'completed') {
      this.state = 'failed'
    }
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
      socket.close()
    }
  }

  getState() {
    return this.state
  }

  private handleMessage(data: unknown) {
    if (typeof data !== 'string') {
      this.fail('语音识别服务返回了无效数据')
      return
    }
    let event: ASRServerEvent
    try {
      event = JSON.parse(data) as ASRServerEvent
    } catch {
      this.fail('语音识别服务返回了无效数据')
      return
    }

    if (
      !event ||
      (event.text !== undefined && typeof event.text !== 'string') ||
      (event.message !== undefined && typeof event.message !== 'string')
    ) {
      this.fail('语音识别服务返回了无效数据')
      return
    }
    switch (event.type) {
      case 'ready':
        if (this.state !== 'connecting') return
        clearTimeout(this.timeout)
        this.state = 'recognizing'
        this.connectResolve?.()
        this.clearConnectPromise()
        break
      case 'transcript':
        if (this.state !== 'connecting') this.handlers.onTranscript?.(event.text ?? '')
        break
      case 'completed':
        if (this.state === 'connecting') return this.fail('语音识别服务返回了无效数据')
        this.state = 'completed'
        this.close()
        this.handlers.onCompleted?.(event.text ?? '')
        break
      case 'error':
        this.fail(event.message || '语音识别失败')
        break
      default:
        this.fail('语音识别服务返回了无效数据')
    }
  }

  private enqueueAudio(audio: ArrayBuffer) {
    if (this.queuedAudioBytes + audio.byteLength > maxQueuedAudioBytes) {
      this.fail('语音识别发送速度过慢')
      throw new Error('语音识别发送速度过慢')
    }
    // 采集端可以在 sendAudio 返回后立即复用或移交缓冲区。
    this.audioQueue.push(audio.slice(0))
    this.queuedAudioBytes += audio.byteLength
  }

  private flushQueue() {
    const socket = this.socket
    if (!socket || socket.readyState !== 1) {
      return
    }
    while (this.audioQueue.length > 0 && socket.bufferedAmount <= backpressureThresholdBytes) {
      const audio = this.audioQueue.shift()!
      this.queuedAudioBytes -= audio.byteLength
      socket.send(audio)
    }
    if (this.audioQueue.length > 0) {
      this.scheduleFlush()
      return
    }
    if (this.commitRequested) {
      this.commitRequested = false
      socket.send(JSON.stringify({ type: 'commit' }))
    }
  }

  private scheduleFlush() {
    if (this.flushTimer !== null) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      try {
        this.flushQueue()
      } catch {
        this.fail('语音识别发送失败')
      }
    }, 20)
  }

  private clearFlushTimer() {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }

  private fail(message: string) {
    if (this.state === 'failed' || this.state === 'completed') return
    this.state = 'failed'
    this.connectReject?.(new Error(message))
    this.clearConnectPromise()
    this.close()
    this.handlers.onError?.(message)
  }

  private clearConnectPromise() {
    this.connectResolve = null
    this.connectReject = null
  }
}
