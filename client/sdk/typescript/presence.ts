import type { Call, OnError } from './common/types.js'
import { profileEvents, type EventSource } from './common/events.js'
export type Presence = { online: boolean | null; last_online_at?: string | null }
export function presenceAPI(call: Call, source: EventSource) {
  const subscribe = profileEvents(source)
  const get = (kind: 'user' | 'app', id: string) => call<Presence>('presence.get', { kind, id })
  function watch(kind: 'user' | 'app', id: string, handler: (state: Presence) => void, onError?: OnError) {
    let active = true,
      seen = false
    const key = id.toLowerCase()
    const stop = subscribe((e) => {
      if (e.name === 'presence.reset') {
        seen = true
        handler({ online: null })
      }
      if (e.name === 'presence.changed' && e.data.kind === kind && e.data.id === key) {
        seen = true
        handler({ online: e.data.online, last_online_at: e.data.last_online_at })
      }
    })
    void get(kind, key).then(
      (v) => {
        if (active && !seen) handler(v)
      },
      (e) => {
        if (active && !seen) onError?.(e)
      },
    )
    return () => {
      active = false
      stop()
    }
  }
  return { get, watch }
}
