import type { Event } from './events.js'

export type ConnectionState = Extract<Event, { name: 'connection.changed' }>['data']
export type ClientState = Readonly<{
  lifecycle: 'idle' | 'starting' | 'active' | 'closing' | 'closed' | 'expired' | 'failed'
  /** 当前实例允许联网，不表示实时连接已经就绪。 */
  online: boolean
  connection: ConnectionState
  /** 最近一次有完整报告的全量校准，不是实时进度。 */
  lastFullSync: 'complete' | 'partial' | null
}>
export type ClientStateAPI = Readonly<{
  current(): ClientState
  subscribe(listener: (snapshot: ClientState) => void): () => void
}>

// 状态是命令回执和事件的只读投影，不驱动网络、存储或重试，也不持有账号数据。
export function stateProjection() {
  type Listener = Parameters<ClientStateAPI['subscribe']>[0]
  const listeners = new Set<Listener>()
  let paused = false
  let resuming: ConnectionState | undefined
  let snapshot: ClientState = Object.freeze({
    lifecycle: 'idle',
    online: false,
    connection: 'offline',
    lastFullSync: null,
  })
  const terminal = () => ['expired', 'failed', 'closed'].includes(snapshot.lifecycle)
  const active = () => !terminal() && snapshot.lifecycle !== 'closing'
  function notify(fn: Listener) {
    try {
      void Promise.resolve(fn(snapshot)).catch(() => {})
    } catch {
      /* 观察者不能影响引擎 */
    }
  }
  function publish(patch: Partial<ClientState>) {
    if (terminal()) return
    const next = { ...snapshot, ...patch }
    if (
      next.lifecycle === snapshot.lifecycle &&
      next.online === snapshot.online &&
      next.connection === snapshot.connection &&
      next.lastFullSync === snapshot.lastFullSync
    )
      return
    snapshot = Object.freeze(next)
    for (const fn of [...listeners]) {
      if (snapshot !== next) break // 回调可能同步关闭账号，不能再交付旧快照。
      if (listeners.has(fn)) notify(fn)
    }
    if (terminal()) listeners.clear()
  }
  const api: ClientStateAPI = Object.freeze({
    current: () => snapshot,
    subscribe(fn: Listener) {
      if (!terminal()) listeners.add(fn)
      notify(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  })
  return {
    api,
    starting() {
      if (snapshot.lifecycle === 'idle') publish({ lifecycle: 'starting' })
    },
    startRejected() {
      if (snapshot.lifecycle === 'starting')
        publish({ lifecycle: 'idle', online: false, connection: 'offline' })
    },
    started(online: boolean) {
      if (snapshot.lifecycle !== 'starting') return
      publish({
        lifecycle: 'active',
        online,
        connection: online
          ? snapshot.connection === 'offline'
            ? 'connecting'
            : snapshot.connection
          : 'offline',
      })
    },
    // 主动离线后屏蔽旧连接事件。重新上线时先暂存早于命令回执的握手结果。
    resume() {
      if (paused) resuming = 'connecting'
    },
    network(online: boolean) {
      if (!active()) return
      const observed = resuming
      resuming = undefined
      paused = !online
      if (!online) publish({ online: false, connection: 'offline' })
      else if (!snapshot.online) publish({ online: true, connection: observed ?? 'connecting' })
    },
    event(name: string | undefined, data: unknown) {
      if (!active() || snapshot.lifecycle === 'idle') return
      if (name === 'connection.changed') {
        if (paused) {
          if (resuming && (data === 'connecting' || data === 'ready' || data === 'disconnected'))
            resuming = data
          return
        }
        if (data === 'offline') publish({ online: false, connection: data })
        else if (data === 'connecting') publish({ online: true, connection: data })
        else if (
          (data === 'ready' || data === 'disconnected') &&
          (snapshot.online || snapshot.lifecycle === 'starting')
        )
          publish({ online: true, connection: data })
      } else if (name === 'sync.completed' && data && typeof data === 'object') {
        const report = data as { scope?: unknown; failed?: unknown }
        if (report.scope === 'all' && Array.isArray(report.failed))
          publish({ lastFullSync: report.failed.length ? 'partial' : 'complete' })
      }
    },
    end(lifecycle: 'closing' | 'closed' | 'expired' | 'failed') {
      publish({ lifecycle, online: false, connection: 'offline' })
    },
  }
}
