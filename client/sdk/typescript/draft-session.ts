import { SDKError, type JsonObject } from './common/types.js'
import type { Message } from './messages.js'
import { isJsonInput } from './common/arguments.js'

export type DraftVersion = { revision: number }
export type DraftSnapshot = DraftVersion & { body: JsonObject | null }
export type DraftSubmission = Readonly<{ kind: 'text' | 'media' | 'transcript'; body: JsonObject | null }>
export type DraftState = DraftSnapshot & {
  loading: boolean
  dirty: boolean
  saving: boolean
  error?: string
  submittingDraft?: DraftSubmission
  pendingReview?: DraftSubmission
}
export type DraftStore = {
  snapshot(id: string): Promise<DraftSnapshot | null>
  saveVersion(id: string, body: JsonObject, expectedRevision?: number): Promise<DraftVersion>
  follow(
    id: string,
    revision: number,
    previous: JsonObject | null,
    body: JsonObject | null,
  ): Promise<DraftVersion>
  clear(id: string): Promise<void>
}
type Listener = (state: DraftState, ownEdit: boolean) => void
type Observer = (id: string, value: JsonObject | null, dirty: boolean) => void
function immutableCopy(value: JsonObject): JsonObject {
  if (!isJsonInput(value)) throw new SDKError('invalid_arguments', 'not_started')
  return JSON.parse(JSON.stringify(value), (_, v) => (v && typeof v === 'object' ? Object.freeze(v) : v))
}

// 明确未受理或用户选择恢复时才合并。提及偏移与输入控件相同，按 UTF-16 计算。
function merge(first: JsonObject | null, next: JsonObject | null) {
  if (!first || !next) return first ?? next
  const left = String(first.text ?? ''),
    right = String(next.text ?? '')
  const offset = left.length + (left && right ? 1 : 0)
  const mentions = [
    ...(Array.isArray(first.mentions) ? first.mentions : []),
    ...(Array.isArray(next.mentions)
      ? next.mentions.map((m) => ({ ...m, start: m?.start + offset, end: m?.end + offset }))
      : []),
  ]
  const body: JsonObject = { ...first, ...next, text: [left, right].filter(Boolean).join('\n') }
  if (mentions.length) body.mentions = mentions
  if (first.replyTarget && !next.replyTarget) body.replyTarget = first.replyTarget
  return immutableCopy(body)
}

// 沿用已有的 review/following 记录，旧版移动端中断的提交也必须先核对。
export function draftRecord(state: DraftState): JsonObject | null {
  const pending = state.submittingDraft ?? state.pendingReview
  if (!pending) return state.body
  return {
    ...(pending.body ?? { text: '' }),
    review: pending.kind,
    ...(pending.kind === 'text' && state.body ? { following: state.body } : {}),
  }
}
function restoreRecord(value: JsonObject | null): Pick<DraftState, 'body' | 'pendingReview'> {
  const row = value && immutableCopy(value)
  if (!row || !['text', 'media', 'transcript'].includes(String(row.review)))
    return { body: row, pendingReview: undefined }
  const { review, following, ...original } = row
  const body = Object.freeze(original)
  const next =
    following && typeof following === 'object' && !Array.isArray(following) ? (following as JsonObject) : null
  return {
    body: review === 'text' ? next : body,
    pendingReview: Object.freeze({ kind: review as DraftSubmission['kind'], body }),
  }
}

// 只重试本地草稿写入。发送指令在结果不明时不能重放。
export async function retryDraft<T>(write: () => Promise<T>, current: () => boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write()
    } catch (error) {
      if (!(error instanceof SDKError) || error.code !== 'storage' || attempt >= 3 || !current()) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
      if (!current()) throw error
    }
  }
}

export function createDraftSessions(
  store: DraftStore,
  send: (id: string, body: JsonObject, version: DraftVersion, reply?: string) => Promise<Message>,
  lifetime: AbortSignal,
) {
  const rooms = new Map<string, ReturnType<typeof room>>()
  let observer: Observer | undefined
  let frozen = false
  const checkActive = () => {
    if (lifetime.aborted) throw new SDKError('closed', 'not_started')
    if (frozen) throw new SDKError('busy', 'not_started')
  }
  lifetime.addEventListener(
    'abort',
    () => {
      for (const entry of rooms.values()) entry.stop()
    },
    { once: true },
  )

  function room(id: string, delay: number) {
    let state: DraftState = Object.freeze({
      body: null,
      revision: 0,
      dirty: false,
      saving: false,
      loading: true,
    })
    const listeners = new Map<Listener, symbol>()
    let count = 0,
      edit = 0,
      resolving = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let writing: Promise<void> | undefined
    // 正文版本在受理之前不动。入队事务若先完成，后续写入仅可修改它刚提升的草稿。
    let pin: { revision: number; following: JsonObject | null; promoted?: number } | undefined
    function publish(patch: Partial<DraftState>, origin?: symbol) {
      state = Object.freeze({ ...state, ...patch })
      const snapshot = state
      for (const [listener, owner] of listeners) {
        if (state !== snapshot) break
        try {
          listener(snapshot, origin === owner)
        } catch {
          /* 单个视图不能阻断落库 */
        }
      }
    }
    function changed(patch: Partial<DraftState>, origin?: symbol) {
      edit++
      publish({ dirty: true, error: undefined, ...patch }, origin)
      observer?.(id, draftRecord(state), state.dirty)
    }
    function collect() {
      if (
        !count &&
        !state.dirty &&
        !state.submittingDraft &&
        !resolving &&
        !writing &&
        rooms.get(id)?.flush === flush
      )
        rooms.delete(id)
    }
    const loaded = store.snapshot(id).then(
      (row) => {
        const restored = restoreRecord(row?.body ?? null)
        // bind 允许在首次读盘完成前输入，不以迟到的读结果覆盖已经发生的编辑。
        if (state.dirty && restored.pendingReview && !state.pendingReview) {
          const input = state.submittingDraft ? merge(state.submittingDraft.body, state.body) : state.body
          changed({
            loading: false,
            revision: row?.revision ?? 0,
            submittingDraft: undefined,
            pendingReview: restored.pendingReview,
            body: merge(restored.body, input),
          })
        } else publish({ loading: false, revision: row?.revision ?? 0, ...(!state.dirty ? restored : {}) })
      },
      (error) => {
        publish({ error: error instanceof SDKError ? error.code : 'storage' })
        throw error
      },
    )
    async function persist(snapshot: DraftState): Promise<DraftVersion> {
      const pending = snapshot.submittingDraft ?? snapshot.pendingReview
      if (pending?.kind === 'text' && pin) {
        const result = await store.follow(id, pin.revision, pin.following, snapshot.body)
        pin.following = snapshot.body
        if (result.revision !== pin.revision) pin.promoted = result.revision
        return result
      }
      const value = draftRecord(snapshot)
      if (!value) {
        await store.clear(id)
        return { revision: 0 }
      }
      const result = await store.saveVersion(id, value, pending ? snapshot.revision : undefined)
      if (pending?.kind === 'text') pin = { revision: result.revision, following: snapshot.body }
      return result
    }
    async function write() {
      if (state.loading) await loaded
      while (state.dirty) {
        const stamp = edit,
          snapshot = state
        publish({ saving: true })
        try {
          const saved = await retryDraft(
            () => persist(snapshot),
            () => stamp === edit,
          )
          publish({ ...saved, dirty: stamp !== edit, saving: false, error: undefined })
          if (!state.dirty) observer?.(id, draftRecord(state), false)
        } catch (error) {
          publish({ saving: false, error: error instanceof SDKError ? error.code : 'storage' })
          throw error
        }
      }
    }
    async function flush(): Promise<DraftVersion> {
      clearTimeout(timer)
      while (writing) await writing
      if (state.dirty) {
        writing = Promise.resolve().then(write)
        try {
          await writing
        } finally {
          writing = undefined
          collect()
        }
      }
      return { revision: state.revision }
    }
    function schedule() {
      clearTimeout(timer)
      timer = setTimeout(() => {
        void flush().catch(() => {})
      }, delay)
    }
    function ensureIdle() {
      if ((state.loading && !state.dirty) || state.submittingDraft || state.pendingReview || resolving)
        throw new SDKError('busy', 'not_started')
    }
    async function submit<T>(
      origin: symbol,
      kind: DraftSubmission['kind'],
      dispatch: (version: DraftVersion) => Promise<T>,
    ) {
      ensureIdle()
      const text = kind === 'text'
      const submittingDraft = Object.freeze({ kind, body: state.body })
      let dispatched = false
      changed({ submittingDraft, body: text ? null : state.body }, origin)
      let result: T
      try {
        await flush()
        checkActive()
        if (state.submittingDraft !== submittingDraft) throw new SDKError('busy', 'not_started')
        dispatched = true
        result = await dispatch({ revision: pin?.revision ?? state.revision })
      } catch (error) {
        if (state.submittingDraft !== submittingDraft) throw error
        if (
          dispatched &&
          (error as { outcome?: string })?.outcome === 'unknown' &&
          // 文本由 SDK 直接受理。外部媒体回调可能已执行其他步骤，不能用其中一步的证据替它下结论。
          !(text && error instanceof SDKError && error.execution === 'not_started') &&
          (error as { code?: string }).code !== 'draft_changed'
        ) {
          publish({ submittingDraft: undefined, pendingReview: submittingDraft }, origin)
          // 如果回执丢失，不重新写入可能已经被事务消费的标记。
          await flush().catch(() => {})
        } else {
          const conflict = (error as { code?: string })?.code === 'draft_changed'
          pin = undefined
          const body = text ? merge(submittingDraft.body, state.body) : state.body
          changed(
            {
              submittingDraft: undefined,
              body,
              dirty: !conflict,
              error: conflict ? 'draft_changed' : undefined,
            },
            origin,
          )
          if (!conflict) await flush().catch(() => {})
        }
        collect()
        throw error
      }
      // 单独等待已经启动的写入，不能让提交回执与它争用版本；本地入队成功不因后续保存失败而改判。
      if (writing) await writing.catch(() => {})
      const revision = pin?.promoted ?? Number((result as Message | undefined)?.draftRevision ?? 0)
      pin = undefined
      if (text) {
        publish({ submittingDraft: undefined, revision }, origin)
        if (!state.dirty) observer?.(id, state.body, false)
      } else changed({ submittingDraft: undefined }, origin)
      await flush().catch(() => {})
      collect()
      return result
    }
    async function resolveReview(origin: symbol, expected: DraftSubmission, restore: boolean) {
      if (!expected || expected !== state.pendingReview || resolving)
        throw new SDKError('draft_changed', 'not_started')
      resolving = true
      try {
        await flush()
        const body = expected.kind === 'text' && restore ? merge(expected.body, state.body) : state.body
        const result = await retryDraft(
          async () => {
            if (body) return store.saveVersion(id, body)
            await store.clear(id)
            return { revision: 0 }
          },
          () => !lifetime.aborted,
        )
        pin = undefined
        changed({ ...result, body, dirty: false, pendingReview: undefined }, origin)
      } finally {
        resolving = false
        collect()
      }
    }
    function attach() {
      checkActive()
      count++
      const origin = Symbol()
      let closed = false
      const check = () => {
        checkActive()
        if (closed) throw new SDKError('closed', 'not_started')
      }
      const ready = Promise.all([loaded, writing?.catch(() => {})]).then(() => {})
      return {
        ready,
        current: () => {
          check()
          return state
        },
        watch(fn: Listener) {
          check()
          const callback: Listener = (s, own) => fn(s, own)
          listeners.set(callback, origin)
          fn(state, false)
          return () => {
            listeners.delete(callback)
          }
        },
        update(value: JsonObject | null) {
          check()
          if (
            state.pendingReview ||
            resolving ||
            (state.submittingDraft && state.submittingDraft.kind !== 'text')
          )
            throw new SDKError('busy', 'not_started')
          changed({ body: value && immutableCopy(value) }, origin)
          schedule()
        },
        flush: () => {
          check()
          return flush()
        },
        async send(
          snapshot: DraftState,
          compose: (draft: Readonly<JsonObject>) => JsonObject,
          replyToMessageId?: string,
        ) {
          check()
          ensureIdle()
          if (!snapshot || snapshot.body !== state.body || typeof compose !== 'function')
            throw new SDKError('draft_changed', 'not_started')
          if (!state.body) throw new SDKError('empty_draft', 'not_started')
          const body = immutableCopy(compose(state.body))
          if (snapshot.body !== state.body) throw new SDKError('draft_changed', 'not_started')
          return submit(origin, 'text', (version) => send(id, body, version, replyToMessageId))
        },
        async sendOther<T>(kind: 'media' | 'transcript', dispatch: () => Promise<T>) {
          check()
          return submit(origin, kind, dispatch)
        },
        async resolveReview(expected: DraftSubmission, restore: boolean) {
          check()
          return resolveReview(origin, expected, restore)
        },
        async close() {
          if (closed) return
          closed = true
          for (const [fn, owner] of listeners) if (owner === origin) listeners.delete(fn)
          count--
          if (lifetime.aborted) return
          try {
            await flush()
          } finally {
            collect()
          }
        },
      }
    }
    return {
      attach,
      flush,
      stop() {
        clearTimeout(timer)
        listeners.clear()
      },
      async recover(value: JsonObject | null) {
        try {
          await loaded
          if (edit || lifetime.aborted || frozen) return
          changed(restoreRecord(value))
          await flush()
        } finally {
          collect()
        }
      },
    }
  }
  function entryFor(id: string, options: { delayMs?: number } = {}) {
    checkActive()
    id = id.toLowerCase()
    const entry = rooms.get(id) ?? room(id, options.delayMs ?? 500)
    rooms.set(id, entry)
    return entry
  }
  function bind(id: string, options?: { delayMs?: number }) {
    return entryFor(id, options).attach()
  }
  async function open(id: string, options?: { delayMs?: number }) {
    const editor = bind(id, options)
    try {
      await editor.ready
      checkActive()
      return editor
    } catch (error) {
      await editor.close().catch(() => {})
      throw error
    }
  }
  async function drain() {
    const results = await Promise.allSettled([...rooms.values()].map((entry) => entry.flush()))
    const failure = results.find((r) => r.status === 'rejected')
    if (failure) throw failure.reason
  }
  return {
    open,
    bind,
    drain,
    observe(fn: Observer) {
      observer = fn
    },
    recover(id: string, record: JsonObject | null) {
      return entryFor(id).recover(record)
    },
    async flushAll() {
      checkActive()
      await drain()
    },
    async prepareHandoff() {
      if (lifetime.aborted) return
      frozen = true
      try {
        await drain()
      } catch (error) {
        frozen = false
        throw error
      }
    },
  }
}
export type DraftEditor = ReturnType<ReturnType<typeof createDraftSessions>['bind']>
