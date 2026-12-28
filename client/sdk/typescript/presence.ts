import type { Call, OnError } from './common/types.js'
import type { ClientStateAPI } from './common/state.js'
import { profileEvents, type EventSource } from './common/events.js'
export type Presence = { online: boolean | null; last_online_at?: string | null }
export function presenceAPI(call: Call, source: EventSource, state: ClientStateAPI) {
  const subscribe = profileEvents(source)
  const get = (kind: 'user' | 'app', id: string) => call<Presence>('presence.get', { kind, id })
  function watch(kind: 'user' | 'app', id: string, handler: (state: Presence) => void, onError?: OnError) {
    let active = true,
      seen = false,
      known = false
    const key = id.toLowerCase()
    let pending: AbortController | undefined
    function cancel() {
      pending?.abort()
      pending = undefined
    }
    function fill() {
      if (!active || known || pending || !state.current().online) return
      const request = (pending = new AbortController())
      // 唯一发布源是内核的 presence.changed。不能用补查回执再次覆盖期间到达的推送。
      void call(
        'presence.get',
        { kind, id: key, fillMissing: true },
        { priority: 'low', signal: request.signal },
      )
        .catch((error) => {
          if (active && !known && pending === request && state.current().online) onError?.(error)
        })
        .finally(() => {
          if (pending === request) pending = undefined
        })
    }
    const stop = subscribe((e) => {
      if (!active) return
      if (e.name === 'presence.reset') {
        cancel()
        known = false
        seen = true
        handler({ online: null })
      }
      if (e.name === 'presence.changed' && e.data.kind === kind && e.data.id === key) {
        known = e.data.online !== null
        seen = true
        if (!known) cancel()
        handler({ online: e.data.online, last_online_at: e.data.last_online_at })
      }
    })
    let connection = state.current().connection
    const stopState = state.subscribe((snapshot) => {
      if (['closing', 'closed', 'expired', 'failed'].includes(snapshot.lifecycle)) {
        active = false
        cancel()
        return
      }
      if (snapshot.connection === connection) return
      connection = snapshot.connection
      if (connection === 'ready') fill()
      else cancel()
    })
    void get(kind, key).then(
      (v) => {
        if (!active || seen) return
        known = v.online !== null
        handler(v)
        if (!seen) fill()
      },
      (e) => {
        if (active && !seen) onError?.(e)
      },
    )
    return () => {
      active = false
      cancel()
      stopState()
      stop()
    }
  }
  return { get, watch }
}
