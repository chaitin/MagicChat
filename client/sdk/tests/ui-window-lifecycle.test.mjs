import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, group, message, waitFor } from './fixture.mjs'

async function choices(t, count = 2, snapshots) {
  const g = group({ last_message_seq: count, my_choice_version: 0 })
  const rows = Array.from({ length: count }, (_, i) => ({
    ...message(g.id, i + 1),
    body: {
      type: 'ui',
      version: 1,
      blocks: [
        {
          type: 'choice',
          title: 'Choose',
          selection: 'single',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
        },
      ],
    },
    choice: { my_option_ids: [] },
  }))
  const f = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/state')) {
      await snapshots?.state?.()
      return { conversations: [g] }
    }
    if (path.endsWith('/choices/query')) {
      const override = await snapshots?.(body.message_ids, g)
      if (override) return override
      return {
        conversation_id: g.id,
        my_choice_version: g.my_choice_version,
        snapshots: body.message_ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: { my_option_ids: g.my_choice_version ? ['a'] : [] },
        })),
      }
    }
    if (path.endsWith('/messages')) {
      const q = body.conversations[0]
      const matching = rows.filter((m) =>
        q.after_seq != null
          ? m.seq > q.after_seq && m.seq <= (q.through_seq ?? count)
          : m.seq < (q.before_seq ?? Infinity),
      )
      const found =
        q.after_seq != null ? matching.slice(0, q.limit ?? 50) : matching.slice(-(q.limit ?? 50))
      return {
        conversations: [
          {
            id: g.id,
            messages: found,
            page: {
              has_more_before: found[0]?.seq > 1,
              next_seq: found.at(-1)?.seq ?? q.through_seq ?? count,
              through_seq: q.through_seq ?? count,
            },
          },
        ],
      }
    }
  })
  const c = await f.start()
  await c.conversations.list()
  return { ...f, c, g, rows }
}

async function readVerified(c, window, query) {
  let changed = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (e.name === 'messages.changed') changed.resolve()
  })
  try {
    const page = await window.list(query)
    for (;;) {
      const next = changed
      const rows = await Promise.all(page.messages.map((m) => c.messages.get(m.id)))
      if (rows.every((m) => m?.uiChoice?.status === 'ready')) return rows
      await next.promise
      if (changed === next) changed = Promise.withResolvers()
    }
  } finally {
    stop()
  }
}

for (const watched of [false, true])
  test(
    `newly displayed UI choices calibrate after sync without a remote page read: watch=${watched}`,
    { timeout: 10000 },
    async (t) => {
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers()
      const f = await choices(t, 1, async () => {
        entered.resolve()
        await release.promise
      })
      t.after(() => release.resolve())
      const body = f.rows[0].body
      f.rows[0].body = { type: 'text', content: 'Initial message' }
      const initial = Promise.withResolvers(),
        ready = Promise.withResolvers()
      const appended = { ...message(f.g.id, 2), body, choice: { my_option_ids: [] } }
      const window = watched
        ? f.c.messages.watch(
            { conversationId: f.g.id },
            (page) => {
              if (page.messages.length === 1) initial.resolve()
              if (page.messages.some((m) => m.id === appended.id && m.uiChoice?.status === 'ready'))
                ready.resolve()
            },
            ready.reject,
          )
        : f.c.messages.observeUIWindow(f.g.id)
      t.after(window)
      // Avoid the compatibility API's automatic binding to a single window.
      if (!watched) t.after(f.c.messages.observeUIWindow(f.g.id))
      if (watched) await initial.promise
      else {
        await window.list({ conversationId: f.g.id })
        t.after(
          f.c.subscribe(async (event) => {
            if (
              event.name === 'messages.changed' &&
              (await f.c.messages.get(appended.id))?.uiChoice?.status === 'ready'
            )
              ready.resolve()
          }),
        )
      }
      const before = f.requests.length
      f.rows.push(appended)
      f.g.last_message_seq = 2
      assert.deepEqual((await f.c.sync({ conversationIds: [f.g.id] })).failed, [])
      if (!watched) {
        // An unscoped cache read must stay local, even while a window is open.
        await f.c.messages.list({ conversationId: f.g.id, localOnly: true })
        assert.equal(
          f.requests.slice(before).filter((r) => r.path.endsWith('/choices/query')).length,
          0,
        )
        const page = await window.list({ conversationId: f.g.id, localOnly: true })
        assert.equal(page.messages.find((m) => m.id === appended.id).uiChoice.status, 'loading')
        await window.list({ conversationId: f.g.id, localOnly: true })
      }
      // The fallback starts at two seconds; it must not rescue this regression.
      let deadline
      try {
        await Promise.race([
          entered.promise,
          new Promise((_, reject) => {
            deadline = setTimeout(
              () => reject(Error('newly displayed choice was not scheduled promptly')),
              1000,
            )
          }),
        ])
      } finally {
        clearTimeout(deadline)
      }
      release.resolve()
      await ready.promise
      const requests = f.requests.slice(before)
      assert.equal(requests.filter((r) => r.path.endsWith('/messages')).length, 1)
      assert.deepEqual(
        requests
          .filter((r) => r.path.endsWith('/choices/query'))
          .flatMap((r) => r.body.message_ids),
        [appended.id],
      )
      assert.equal((await f.c.messages.get(appended.id)).uiChoice.status, 'ready')
    },
  )

for (const overlap of [false, true])
  test(
    `closing one window releases only its exclusive choices: overlap=${overlap}`,
    { timeout: 5000 },
    async (t) => {
      const f = await choices(t)
      const first = f.c.messages.observeUIWindow(f.g.id)
      const second = f.c.messages.observeUIWindow(f.g.id)
      t.after(first)
      t.after(second)
      // Explicit scope remains correct even after a second window has opened.
      await readVerified(f.c, first, { conversationId: f.g.id, beforeSeq: 2, limit: 1 })
      await readVerified(f.c, second, {
        conversationId: f.g.id,
        limit: overlap ? 2 : 1,
        refresh: true,
      })
      first()
      await f.c.messages.get(f.rows[0].id)
      const before = f.requests.length
      f.g.my_choice_version = 1
      assert.deepEqual((await f.c.sync({ conversationIds: [f.g.id] })).failed, [])
      const queried = f.requests
        .slice(before)
        .filter((r) => r.path.endsWith('/choices/query'))
        .flatMap((r) => r.body.message_ids)
      assert.deepEqual(queried.sort(), (overlap ? f.rows : f.rows.slice(1)).map((m) => m.id).sort())
      await assert.rejects(first.list({ conversationId: f.g.id }), /window_closed/)
      await assert.rejects(
        second.list({ conversationId: crypto.randomUUID() }),
        /invalid_conversation/,
      )
    },
  )

test(
  'a closed window cannot apply a delayed exclusive snapshot while another window remains open',
  { timeout: 5000 },
  async (t) => {
    const entered = Promise.withResolvers(),
      unblock = Promise.withResolvers()
    let blocked = false
    const f = await choices(t, 2, async () => {
      if (blocked) {
        entered.resolve()
        await unblock.promise
      }
    })
    t.after(() => unblock.resolve())
    const first = f.c.messages.observeUIWindow(f.g.id),
      second = f.c.messages.observeUIWindow(f.g.id)
    t.after(first)
    t.after(second)
    await readVerified(f.c, first, { conversationId: f.g.id, beforeSeq: 2, limit: 1 })
    await readVerified(f.c, second, { conversationId: f.g.id, limit: 1, refresh: true })
    f.g.my_choice_version = 1
    blocked = true
    const syncing = f.c.sync({ conversationIds: [f.g.id] })
    await entered.promise
    first()
    await f.c.messages.get(f.rows[0].id)
    unblock.resolve()
    assert.deepEqual((await syncing).failed, [])
    assert.deepEqual((await f.c.messages.get(f.rows[0].id)).choice.my_option_ids, [])
    assert.deepEqual((await f.c.messages.get(f.rows[1].id)).choice.my_option_ids, ['a'])
  },
)

test(
  'a higher second-batch version rechecks older batches before reporting sync complete',
  { timeout: 10000 },
  async (t) => {
    let phase = false,
      batches = 0,
      target
    const f = await choices(t, 200, (ids, state) => {
      if (phase) {
        batches++
        if (batches === 1) target = ids[0]
        if (batches === 2) state.my_choice_version = 2
      }
      return {
        conversation_id: state.id,
        my_choice_version: state.my_choice_version,
        snapshots: ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: {
            my_option_ids: state.my_choice_version === 2 && message_id === target ? ['a'] : [],
          },
        })),
      }
    })
    const window = f.c.messages.observeUIWindow(f.g.id)
    t.after(window)
    await readVerified(f.c, window, { conversationId: f.g.id, limit: 100 })
    await readVerified(f.c, window, { conversationId: f.g.id, beforeSeq: 101, limit: 100 })
    phase = true
    f.g.my_choice_version = 1
    assert.deepEqual((await f.c.sync({ conversationIds: [f.g.id] })).failed, [])
    const row = await f.c.messages.get(target)
    assert.equal(batches, 3)
    assert.equal(row.verified_my_choice_version, 2)
    assert.deepEqual(row.uiChoice, { answer: ['a'], status: 'ready' })
  },
)

test(
  'failure while rechecking an older batch leaves controls disabled across cache restart',
  { timeout: 10000 },
  async (t) => {
    let phase = false,
      batches = 0,
      target,
      failing = true
    const f = await choices(t, 200, (ids, state) => {
      if (phase) {
        batches++
        if (batches === 1) target = ids[0]
        if (batches >= 2) state.my_choice_version = 2
        if (batches >= 3 && failing) return { statusCode: 503, code: 'network' }
      }
      return {
        conversation_id: state.id,
        my_choice_version: state.my_choice_version,
        snapshots: ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: { my_option_ids: [] },
        })),
      }
    })
    const window = f.c.messages.observeUIWindow(f.g.id)
    t.after(window)
    await readVerified(f.c, window, { conversationId: f.g.id, limit: 100 })
    await readVerified(f.c, window, { conversationId: f.g.id, beforeSeq: 101, limit: 100 })
    phase = true
    f.g.my_choice_version = 1
    const report = await f.c.sync({ conversationIds: [f.g.id] })
    assert.equal(report.failed[0].code, 'network')
    const row = await f.c.messages.get(target)
    assert.equal(row.verified_my_choice_version, 1)
    assert.equal(row.required_my_choice_version, 2)
    assert.equal(row.uiChoice.status, 'loading')
    await assert.rejects(
      f.c.messages.vote({ conversationId: f.g.id, messageId: target, optionIds: ['a'] }),
      { code: 'choice_unverified' },
    )
    await f.c.close()
    const offline = await f.start(false)
    assert.equal((await offline.messages.get(target)).uiChoice.status, 'loading')
    await offline.close()
    failing = false
    const restored = await f.start()
    const restoredWindow = restored.messages.observeUIWindow(f.g.id)
    t.after(restoredWindow)
    await readVerified(restored, restoredWindow, { conversationId: f.g.id, limit: 100 })
    await readVerified(restored, restoredWindow, {
      conversationId: f.g.id,
      beforeSeq: 101,
      limit: 100,
    })
    assert.equal((await restored.messages.get(target)).uiChoice.status, 'ready')
  },
)

test(
  'closing a window during its state refresh does not convert its page into a one-shot query',
  { timeout: 5000 },
  async (t) => {
    const entered = Promise.withResolvers(),
      unblock = Promise.withResolvers()
    let blocked = false
    const hook = Object.assign(() => undefined, {
      async state() {
        if (blocked) {
          entered.resolve()
          await unblock.promise
        }
      },
    })
    const f = await choices(t, 2, hook)
    t.after(() => unblock.resolve())
    const second = f.c.messages.observeUIWindow(f.g.id)
    t.after(second)
    await readVerified(f.c, second, { conversationId: f.g.id, limit: 1 })
    const first = f.c.messages.observeUIWindow(f.g.id)
    t.after(first)
    blocked = true
    await first.list({ conversationId: f.g.id, beforeSeq: 2, limit: 1, refresh: true })
    await entered.promise
    first()
    await f.c.messages.get(f.rows[0].id)
    const before = f.requests.length
    blocked = false
    f.g.my_choice_version = 1
    unblock.resolve()
    assert.deepEqual((await f.c.sync({ conversationIds: [f.g.id] })).failed, [])
    const queried = f.requests
      .slice(before)
      .filter((r) => r.path.endsWith('/choices/query'))
      .flatMap((r) => r.body.message_ids)
    assert.ok(!queried.includes(f.rows[0].id))
    assert.deepEqual((await f.c.messages.get(f.rows[0].id)).choice.my_option_ids, [])
    assert.deepEqual((await f.c.messages.get(f.rows[1].id)).choice.my_option_ids, ['a'])
  },
)

test(
  'private UI choice hints remain IM synchronization signals after application event separation',
  { timeout: 5000 },
  async (t) => {
    const f = await choices(t, 1)
    let ws
    const connected = [...f.wss.clients][0]
    if (connected) ws = connected
    else ws = await new Promise((resolve) => f.wss.once('connection', resolve))
    const window = f.c.messages.observeUIWindow(f.g.id)
    t.after(window)
    await readVerified(f.c, window, { conversationId: f.g.id })
    const applications = []
    const stop = f.c.subscribe((e) => {
      if (e.name === 'application.event') applications.push(e.data.event)
    })
    t.after(stop)
    f.g.my_choice_version = 1
    const synced = waitFor(f.c, 'sync.completed', (d) => d.scope === 'targeted')
    ws.send(
      JSON.stringify({
        v: 2,
        kind: 'event',
        stream: 'personal_state',
        event: 'message.ui_choice_updated',
        payload: { conversation_id: f.g.id, message_id: f.rows[0].id, my_choice_version: 1 },
      }),
    )
    await synced
    assert.deepEqual((await f.c.messages.get(f.rows[0].id)).uiChoice, {
      answer: ['a'],
      status: 'ready',
    })
    assert.deepEqual(applications, [])
  },
)

test(
  'independent watch subscriptions attach pages to their own window handles',
  { timeout: 5000 },
  async (t) => {
    const f = await choices(t)
    const firstReady = Promise.withResolvers(),
      secondReady = Promise.withResolvers()
    const first = f.c.messages.watch(
      { conversationId: f.g.id, beforeSeq: 2, limit: 1 },
      (page) => {
        if (page.messages.length && page.messages.every((m) => m.uiChoice?.status === 'ready'))
          firstReady.resolve()
      },
      firstReady.reject,
    )
    const second = f.c.messages.watch(
      { conversationId: f.g.id, limit: 1, refresh: true },
      (page) => {
        if (page.messages.some((m) => m.id === f.rows[1].id && m.uiChoice?.status === 'ready'))
          secondReady.resolve()
      },
      secondReady.reject,
    )
    t.after(first)
    t.after(second)
    await Promise.all([firstReady.promise, secondReady.promise])
    first()
    await f.c.messages.get(f.rows[0].id)
    const before = f.requests.length
    f.g.my_choice_version = 1
    assert.deepEqual((await f.c.sync({ conversationIds: [f.g.id] })).failed, [])
    const queried = f.requests
      .slice(before)
      .filter((r) => r.path.endsWith('/choices/query'))
      .flatMap((r) => r.body.message_ids)
    assert.deepEqual(queried, [f.rows[1].id])
  },
)
