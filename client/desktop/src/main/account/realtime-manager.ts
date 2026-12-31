import { randomUUID } from "node:crypto"
import { getCACertificates } from "node:tls"
import WebSocket, { type RawData } from "ws"
import { AuthFailure, isRecord } from "../../shared/auth"

const MAX_BUFFERED_EVENTS = 1_000
const MAX_MESSAGE_BYTES = 1024 * 1024
const HEARTBEAT_TIMEOUT_MS = 65_000
const READY_EVENT = "system.ready"
const STABLE_CONNECTION_MS = 30_000

type RecoveryDetails = {
  phase?: "connecting" | "waiting" | "synchronizing"
  attempt?: number
  nextRetryAt?: number
  error?: { code: string; message: string }
}

function authenticationError(error: unknown): error is AuthFailure {
  return (
    error instanceof AuthFailure &&
    [
      "unauthorized",
      "not_authenticated",
      "invalid_session",
      "expired_session",
      "http_401",
      "account_disabled",
    ].includes(error.code)
  )
}

export function reconnectDelay(attempt: number, random = Math.random()): number {
  const base = Math.min(30_000, 1_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 5))
  return Math.round(base * (0.8 + Math.max(0, Math.min(random, 1)) * 0.2))
}

export type RealtimeEvent = {
  id: string
  cursor: number | null
  name: string
  payload: unknown
}

export type RealtimeState = "loading" | "ready" | "failed"

type PendingRequest = {
  resolve: (payload: unknown) => void
  reject: (error: unknown) => void
}

type RealtimeResponse = {
  replyTo: string
  ok: boolean
  payload: unknown
  errorMessage: string
}

export class RealtimeManager {
  private socket?: WebSocket
  private reconnectTimer?: NodeJS.Timeout
  private heartbeatTimer?: NodeJS.Timeout
  private reconnectAttempt = 0
  private generation = 0
  private connecting = false
  private readyAt = 0
  private running = false
  private ready = false
  private synchronizing = false
  private bufferedEvents: RealtimeEvent[] = []
  private overflowed = false
  private unauthorizedRecoveryAttempted = false
  private eventQueue = Promise.resolve()
  private synchronizationQueue = Promise.resolve()
  private readyWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = []
  private pendingRequests = new Map<string, PendingRequest>()

  constructor(
    private readonly options: {
      serverUrl: string
      token: string | ((previousToken?: string) => Promise<string>)
      synchronize: () => Promise<void>
      applyPresenceEvent: (event: RealtimeEvent) => void
      applyEvent: (event: RealtimeEvent) => Promise<void>
      onRTC?: () => void
      onStateChange: (state: RealtimeState, details?: RecoveryDetails) => void
    },
  ) {}

  start(): Promise<void> {
    if (!this.running) {
      this.running = true
      this.setLoading()
      this.connect()
    }
    return this.waitUntilReady()
  }

  waitUntilReady(): Promise<void> {
    if (this.ready) return Promise.resolve()
    if (!this.running) {
      return Promise.reject(new AuthFailure("realtime_closed", "实时连接已关闭"))
    }
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }))
  }

  sendRequest(method: string, payload: unknown): Promise<unknown> {
    const socket = this.socket
    if (!this.ready || !socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new AuthFailure("realtime_unavailable", "实时连接未建立"))
    }
    const id = randomUUID()
    const message = JSON.stringify({ v: 1, kind: "request", id, method, payload })
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject })
      socket.send(message, (error) => {
        if (!error) return
        const pending = this.pendingRequests.get(id)
        if (!pending) return
        this.pendingRequests.delete(id)
        pending.reject(new AuthFailure("realtime_request", "发送实时请求失败"))
      })
    })
  }

  close() {
    if (!this.running) return
    this.running = false
    this.ready = false
    this.synchronizing = false
    this.connecting = false
    this.generation += 1
    this.bufferedEvents = []
    this.clearReconnectTimer()
    this.clearHeartbeatTimer()
    const socket = this.socket
    this.socket = undefined
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close()
    const error = new AuthFailure("realtime_closed", "实时连接已关闭")
    this.rejectReadyWaiters(error)
    this.rejectPendingRequests(error)
  }

  retry() {
    if (!this.running || this.ready || this.synchronizing || this.connecting || this.socket) return
    this.clearReconnectTimer()
    this.connect()
  }

  private scheduleReconnect() {
    if (!this.running || this.reconnectTimer) return
    const delay = reconnectDelay(this.reconnectAttempt++)
    this.options.onStateChange("loading", {
      phase: "waiting",
      attempt: this.reconnectAttempt,
      nextRetryAt: Date.now() + delay,
    })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.connect()
    }, delay)
  }

  private connect() {
    if (!this.running || this.connecting || this.socket || this.reconnectTimer) return
    this.connecting = true
    this.options.onStateChange("loading", { phase: "connecting", attempt: this.reconnectAttempt })
    const generation = ++this.generation
    void this.connectWithToken(generation).catch(() => {
      if (this.running && generation === this.generation)
        this.failPermanently(
          new AuthFailure("realtime_connect", "无法创建实时连接，请检查服务器配置"),
        )
    })
  }

  private async connectWithToken(generation: number) {
    let token: string
    try {
      token =
        typeof this.options.token === "string" ? this.options.token : await this.options.token()
    } catch (error) {
      if (this.running && generation === this.generation && authenticationError(error)) {
        this.failPermanently(new AuthFailure("unauthorized", "登录已失效，请重新登录"))
        return
      }
      if (this.running && generation === this.generation) {
        this.connecting = false
        this.setLoading()
        this.scheduleReconnect()
      }
      return
    }
    if (!this.running || generation !== this.generation) return
    this.connecting = false
    const socket = new WebSocket(buildRealtimeWebSocketUrl(this.options.serverUrl), {
      headers: { Authorization: `Bearer ${token}` },
      // Electron 的 HTTP 请求信任系统证书，Node 的 ws 也需要包含用户已信任的 CA。
      ca: [...getCACertificates("default"), ...getCACertificates("system")],
      handshakeTimeout: 20_000,
      maxPayload: MAX_MESSAGE_BYTES,
      perMessageDeflate: false,
    })
    this.socket = socket
    this.bufferedEvents = []
    this.overflowed = false

    socket.on("open", () => this.armHeartbeat(socket, generation))
    socket.on("ping", () => this.armHeartbeat(socket, generation))
    socket.on("message", (data, isBinary) => {
      if (isBinary || !this.isCurrent(socket, generation)) return
      this.armHeartbeat(socket, generation)
      this.handleMessage(socket, generation, data)
    })
    socket.on("close", () => this.handleClose(socket, generation))
    socket.on("error", (error: Error & { code?: string }) => {
      if (
        this.isCurrent(socket, generation) &&
        [
          "CERT_HAS_EXPIRED",
          "DEPTH_ZERO_SELF_SIGNED_CERT",
          "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
          "ERR_TLS_CERT_ALTNAME_INVALID",
        ].includes(error.code ?? "")
      ) {
        this.failPermanently(
          new AuthFailure("realtime_certificate", "服务器证书验证失败，请检查证书配置"),
        )
      }
    })
    socket.on("unexpected-response", (_request, response) => {
      response.resume()
      if (
        response.statusCode === 401 &&
        typeof this.options.token !== "string" &&
        !this.unauthorizedRecoveryAttempted
      ) {
        this.unauthorizedRecoveryAttempted = true
        void this.options
          .token(token)
          .then((replacement) => {
            if (!this.isCurrent(socket, generation)) return
            if (replacement !== token) socket.terminate()
            else this.failPermanently(new AuthFailure("unauthorized", "登录已失效，请重新登录"))
          })
          .catch((error: unknown) => {
            if (!this.isCurrent(socket, generation)) return
            this.unauthorizedRecoveryAttempted = false
            this.handleProcessingFailure(socket, generation, error)
          })
      } else if (response.statusCode === 401) {
        this.failPermanently(new AuthFailure("unauthorized", "登录已失效，请重新登录"))
      } else if (response.statusCode === 429 || (response.statusCode ?? 0) >= 500)
        socket.terminate()
      else
        this.failPermanently(
          new AuthFailure("realtime_handshake", "服务器拒绝实时连接，请检查服务器配置或客户端版本"),
        )
    })
  }

  private handleMessage(socket: WebSocket, generation: number, data: RawData) {
    const envelope = parseEnvelope(data)
    if (!envelope || !this.isCurrent(socket, generation)) return
    if ("replyTo" in envelope) {
      this.handleResponse(envelope)
      return
    }
    if (envelope.name.startsWith("rtc.")) {
      this.options.onRTC?.()
      return
    }
    if (envelope.name === READY_EVENT) {
      this.options.onRTC?.()
      if (!this.synchronizing && !this.ready) void this.synchronize(socket, generation)
      return
    }
    // 短时状态不能等待资料和历史补同步；回复到达也须立即清除同发送者状态。
    if (envelope.name === "conversation.status" || envelope.name === "message.created") {
      try {
        this.options.applyPresenceEvent(envelope)
      } catch {
        socket.terminate()
        return
      }
      if (envelope.name === "conversation.status") return
    }
    if (this.synchronizing || !this.ready) {
      if (this.bufferedEvents.length >= MAX_BUFFERED_EVENTS) {
        this.overflowed = true
        socket.terminate()
        return
      }
      this.bufferedEvents.push(envelope)
      return
    }
    this.enqueueEvent(socket, generation, envelope)
  }

  private synchronize(socket: WebSocket, generation: number) {
    this.synchronizing = true
    this.options.onStateChange("loading", {
      phase: "synchronizing",
      attempt: this.reconnectAttempt,
    })
    // 上一代连接的同步和缓冲事件落库结束后，新一代才可开始写入。
    const pending = this.synchronizationQueue.then(() =>
      this.runSynchronization(socket, generation),
    )
    this.synchronizationQueue = pending.catch(() => undefined)
    return pending
  }

  private async runSynchronization(socket: WebSocket, generation: number) {
    try {
      if (!this.isCurrent(socket, generation)) return
      await this.eventQueue
      if (!this.isCurrent(socket, generation)) return
      await this.options.synchronize()
      if (!this.isCurrent(socket, generation)) return
      while (this.bufferedEvents.length > 0) {
        const event = this.bufferedEvents.shift()
        if (event) await this.options.applyEvent(event)
        if (!this.isCurrent(socket, generation) || this.overflowed) return
      }
      if (!this.isCurrent(socket, generation) || this.overflowed) return
      this.synchronizing = false
      this.ready = true
      this.unauthorizedRecoveryAttempted = false
      this.readyAt = Date.now()
      this.options.onStateChange("ready")
      this.resolveReadyWaiters()
    } catch (error) {
      this.handleProcessingFailure(socket, generation, error)
    }
  }

  private enqueueEvent(socket: WebSocket, generation: number, event: RealtimeEvent) {
    this.eventQueue = this.eventQueue
      .then(async () => {
        if (!this.isCurrent(socket, generation) || !this.ready) return
        await this.options.applyEvent(event)
      })
      .catch((error: unknown) => {
        this.handleProcessingFailure(socket, generation, error)
      })
  }

  private handleProcessingFailure(socket: WebSocket, generation: number, error: unknown) {
    if (!this.isCurrent(socket, generation)) return
    if (authenticationError(error)) {
      this.failPermanently(new AuthFailure("unauthorized", error.message))
    } else if (
      error instanceof AuthFailure &&
      (["network", "timeout", "http_429"].includes(error.code) || /^http_5\d\d$/.test(error.code))
    ) {
      socket.terminate()
    } else {
      this.failPermanently(
        error instanceof AuthFailure
          ? error
          : new AuthFailure(
              "realtime_event",
              error instanceof Error ? error.message : "实时数据处理失败",
            ),
      )
    }
  }

  private handleClose(socket: WebSocket, generation: number) {
    if (!this.isCurrent(socket, generation)) return
    this.socket = undefined
    if (this.ready && Date.now() - this.readyAt >= STABLE_CONNECTION_MS) this.reconnectAttempt = 0
    this.clearHeartbeatTimer()
    this.synchronizing = false
    this.bufferedEvents = []
    this.rejectPendingRequests(new AuthFailure("realtime_closed", "实时连接已断开"))
    this.setLoading()
    if (!this.running) return
    if (this.reconnectAttempt === 0) {
      this.reconnectAttempt = 1
      this.connect()
    } else this.scheduleReconnect()
  }

  private setLoading() {
    if (this.ready) this.ready = false
    this.options.onStateChange("loading", { phase: "connecting", attempt: this.reconnectAttempt })
  }

  private failPermanently(error: AuthFailure) {
    this.running = false
    this.ready = false
    this.synchronizing = false
    this.clearReconnectTimer()
    this.clearHeartbeatTimer()
    const socket = this.socket
    this.socket = undefined
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate()
    this.connecting = false
    this.options.onStateChange("failed", { error: { code: error.code, message: error.message } })
    this.rejectReadyWaiters(error)
    this.rejectPendingRequests(error)
  }

  private handleResponse(response: RealtimeResponse) {
    const pending = this.pendingRequests.get(response.replyTo)
    if (!pending) return
    this.pendingRequests.delete(response.replyTo)
    if (response.ok) pending.resolve(response.payload)
    else pending.reject(new AuthFailure("realtime_request", response.errorMessage))
  }

  private rejectPendingRequests(error: unknown) {
    for (const pending of this.pendingRequests.values()) pending.reject(error)
    this.pendingRequests.clear()
  }

  private isCurrent(socket: WebSocket, generation: number) {
    return this.running && this.socket === socket && this.generation === generation
  }

  private clearReconnectTimer() {
    if (!this.reconnectTimer) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private armHeartbeat(socket: WebSocket, generation: number) {
    this.clearHeartbeatTimer()
    this.heartbeatTimer = setTimeout(() => {
      if (this.isCurrent(socket, generation)) socket.terminate()
    }, HEARTBEAT_TIMEOUT_MS)
  }

  private clearHeartbeatTimer() {
    if (!this.heartbeatTimer) return
    clearTimeout(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }

  private resolveReadyWaiters() {
    const waiters = this.readyWaiters.splice(0)
    for (const waiter of waiters) waiter.resolve()
  }

  private rejectReadyWaiters(error: unknown) {
    const waiters = this.readyWaiters.splice(0)
    for (const waiter of waiters) waiter.reject(error)
  }
}

function buildRealtimeWebSocketUrl(serverUrl: string) {
  const url = new URL("api/client/ws", `${serverUrl.replace(/\/+$/, "")}/`)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  return url.toString()
}

function parseEnvelope(data: RawData): RealtimeEvent | RealtimeResponse | null {
  let value: unknown
  try {
    value = JSON.parse(rawDataText(data))
  } catch {
    return null
  }
  if (!isRecord(value) || value.v !== 1) return null
  if (value.kind === "response") {
    if (typeof value.reply_to !== "string" || !value.reply_to || typeof value.ok !== "boolean") {
      return null
    }
    const error = isRecord(value.error) ? value.error : undefined
    return {
      replyTo: value.reply_to,
      ok: value.ok,
      payload: value.payload,
      errorMessage:
        typeof error?.message === "string" && error.message ? error.message : "实时请求失败",
    }
  }
  if (value.kind !== "event" || typeof value.event !== "string" || !value.event) return null
  return {
    id: typeof value.id === "string" && value.id ? value.id : randomUUID(),
    cursor: Number.isSafeInteger(value.cursor) ? Number(value.cursor) : null,
    name: value.event,
    payload: value.payload,
  }
}

function rawDataText(data: RawData) {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8")
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8")
  return Buffer.from(data).toString("utf8")
}
