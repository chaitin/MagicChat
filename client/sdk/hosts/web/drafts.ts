import type { Client, JsonObject, Target } from '../../typescript/index.js'
import { SDKError } from '../../typescript/common/types.js'
import type { createDraftSessions } from '../../typescript/draft-session.js'

type Draft = JsonObject & { updatedAt: number }
type Edit = { value: JsonObject | null; at: number }
type Snapshot = { drafts: Record<string, unknown>; cleared: Record<string, number> }

// 浏览器可能在 SQLite 回执到来前销毁 Worker。只有未确认项才在主线程同步备份。
export function webDrafts(
  target: Target,
  store: Client['drafts'],
  recovery: Pick<ReturnType<typeof createDraftSessions>, 'observe' | 'recover'>,
) {
  const { userId, serverId, serverUrl } = target
  // 原 Web 应用一直使用同源 web + userId。其他目标不得读写它的旧版快照。
  const original = serverId === 'web' && serverUrl === globalThis.location?.origin
  const scope = original ? encodeURIComponent(userId) : ':' + JSON.stringify([serverId, serverUrl, userId])
  const key = 'magicchat:client:conversation-drafts:v1:' + scope
  const legacyClear = 'magicchat:draft-clear:' + userId + ':'
  const pending = new Map<string, Edit>()
  let reading: Map<string, Edit> | undefined
  let closed = false
  let draining = false

  function read(): Snapshot {
    const empty = { drafts: Object.create(null), cleared: Object.create(null) }
    try {
      const raw = localStorage.getItem(key)
      if (!raw) return empty
      const saved = JSON.parse(raw)
      if (saved?.version !== 1) return empty
      for (const field of ['drafts', 'cleared'] as const) {
        const value = saved[field]
        if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(empty[field], value)
      }
    } catch {
      /* 禁用本地存储时仍可使用 Worker。 */
    }
    return empty
  }

  function persist(snapshot: Snapshot) {
    if (Object.keys(snapshot.drafts).length || Object.keys(snapshot.cleared).length)
      localStorage.setItem(key, JSON.stringify({ version: 1, ...snapshot }))
    else localStorage.removeItem(key)
  }

  function acknowledge(id: string) {
    try {
      const saved = read()
      if (id in saved.drafts || id in saved.cleared) {
        delete saved.drafts[id]
        delete saved.cleared[id]
        persist(saved)
      }
      if (original) localStorage.removeItem(legacyClear + id)
    } catch {
      /* 下次恢复时再核对更新时间。 */
    }
  }

  // 只观察公共编辑器的未确认记录。Web 不再持有第二套写入队列或防抖定时器。
  recovery.observe((id, value, dirty) => {
    if (closed) return
    const edit = { value, at: Date.now() }
    reading?.set(id, edit)
    if (dirty) pending.set(id, edit)
    else {
      pending.delete(id)
      acknowledge(id)
    }
  })

  function checkpoint() {
    if (!draining) void store.flushAll().catch(() => {})
    if (!pending.size || closed) return
    try {
      const snapshot = read()
      for (const [id, { value, at }] of pending) {
        if (value) {
          snapshot.drafts[id] = value
          delete snapshot.cleared[id]
        } else {
          delete snapshot.drafts[id]
          snapshot.cleared[id] = at
        }
      }
      persist(snapshot)
      if (original) for (const id of pending.keys()) localStorage.removeItem(legacyClear + id)
    } catch {
      /* 同步备份失败不应中断正常的 SQLite 写入。 */
    }
  }

  async function restore<T extends Draft>(normalize: (raw: unknown) => T | null, maxAgeMs: number) {
    if (closed || draining) throw new SDKError('closed')
    // 读库时可能有新输入，甚至已收到其写入回执，不能再用旧快照覆盖。
    const edits = (reading = new Map(pending))
    const rows = await store.list()
    if (closed || reading !== edits) throw new SDKError('cancelled')
    reading = undefined
    const saved = read()
    const result: Record<string, T> = Object.create(null)
    const repairs: Promise<void>[] = []
    function parse(value: unknown) {
      const raw = value as JsonObject | null
      const draft = normalize(raw)
      if (!draft) return null
      const review = raw?.review
      if (review !== 'text' && review !== 'media' && review !== 'transcript')
        return { record: draft, editing: draft, at: draft.updatedAt }
      const following = normalize(raw?.following)
      return {
        record: { ...draft, review, ...(following ? { following } : {}) },
        editing: review === 'text' ? following : draft,
        at: Math.max(draft.updatedAt, following?.updatedAt ?? 0),
      }
    }
    const ids = new Set([
      ...Object.keys(rows),
      ...Object.keys(saved.drafts),
      ...Object.keys(saved.cleared),
      ...edits.keys(),
    ])
    for (const id of ids) {
      if (!id) continue
      if (edits.has(id)) {
        const draft = parse(edits.get(id)?.value)?.editing
        if (draft) result[id] = draft
        continue
      }
      const stored = parse(rows[id])
      const backup = parse(saved.drafts[id])
      const cleared = saved.cleared[id]
      let legacy = false
      if (original) {
        try {
          legacy = !!localStorage.getItem(legacyClear + id)
        } catch {
          /* 只读 SQLite */
        }
      }
      const latest = backup && (!stored || backup.at > stored.at) ? backup : stored
      if (
        legacy ||
        (Number.isFinite(cleared) && (!latest || cleared >= latest.at)) ||
        (latest && Date.now() - latest.at > maxAgeMs)
      ) {
        if (stored || legacy) repairs.push(recovery.recover(id, null))
        else acknowledge(id)
        continue
      }
      if (latest?.editing) result[id] = latest.editing
      if (latest && latest === backup) repairs.push(recovery.recover(id, latest.record))
      else if (id in saved.drafts || id in saved.cleared) acknowledge(id)
    }
    await Promise.all(repairs)
    return result
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') checkpoint()
  }
  globalThis.window?.addEventListener('pagehide', checkpoint)
  globalThis.document?.addEventListener('visibilitychange', onVisibility)
  function stop() {
    if (closed || draining) return
    draining = true
    globalThis.window?.removeEventListener('pagehide', checkpoint)
    globalThis.document?.removeEventListener('visibilitychange', onVisibility)
    checkpoint()
    reading = undefined
  }
  function close() {
    stop()
    closed = true
  }
  return {
    api: { ...store, restore },
    stop,
    close,
  }
}
