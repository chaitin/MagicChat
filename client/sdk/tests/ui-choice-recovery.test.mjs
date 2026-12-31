import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fixture, group, message, waitFor } from './fixture.mjs'

async function setup(t, hooks = {}) {
  const g = group({ last_message_seq: 1, my_choice_version: 0 }),
    m = message(g.id, 1)
  m.body = {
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
  }
  m.choice = { my_option_ids: [] }
  let answer = []
  const f = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/messages'))
      return {
        conversations: [
          {
            id: g.id,
            messages: [m],
            page: { has_more_before: false, next_seq: 1, through_seq: 1 },
          },
        ],
      }
    if (path.endsWith('/choices/query')) {
      const response = {
        conversation_id: g.id,
        my_choice_version: g.my_choice_version,
        snapshots: body.message_ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: { my_option_ids: [...answer] },
        })),
      }
      return (await hooks.snapshot?.(response)) ?? response
    }
    if (path.endsWith('/choice-response')) {
      await hooks.vote?.()
      g.my_choice_version++
      answer = body.option_ids
      return {
        conversation_id: g.id,
        message_id: m.id,
        my_choice_version: g.my_choice_version,
        choice: { my_option_ids: [...answer] },
      }
    }
  })
  const c = await f.start()
  await c.conversations.list()
  const w = c.messages.observeUIWindow(g.id)
  t.after(w)
  let changed = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (e.name === 'messages.changed') changed.resolve()
  })
  try {
    await w.list({ conversationId: g.id })
    while (true) {
      const next = changed
      const row = await c.messages.get(m.id)
      if (row.uiChoice.status === 'ready') break
      await next.promise
      if (next === changed) changed = Promise.withResolvers()
    }
  } finally {
    stop()
  }
  return { ...f, c, g, m, w }
}

test(
  'a failed availability invalidation must not suppress the next read calibration',
  { timeout: 5000 },
  async (t) => {
    let block = false
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers()
    const f = await setup(t, {
      async snapshot() {
        if (block) {
          entered.resolve()
          await release.promise
        }
      },
    })
    t.after(() => release.resolve())
    const db = new DatabaseSync(join(f.directory, readdirSync(f.directory)[0], 'client.db'))
    t.after(() => db.close())
    db.exec(
      `CREATE TRIGGER review_failure BEFORE UPDATE OF data ON messages WHEN COALESCE(json_extract(OLD.data,'$.ui_choice_needs_verification'),0)<>1 AND json_extract(NEW.data,'$.ui_choice_needs_verification')=1 BEGIN SELECT RAISE(ABORT,'review_storage_failure'); END`,
    )
    f.w()
    await f.c.messages.get(f.m.id)
    const newWindow = f.c.messages.observeUIWindow(f.g.id)
    t.after(newWindow)
    await assert.rejects(newWindow.list({ conversationId: f.g.id }), { code: 'storage' })
    db.exec('DROP TRIGGER review_failure')
    const before = f.requests.length
    block = true
    const page = await newWindow.list({ conversationId: f.g.id })
    // A barrier ensures the retry has had an opportunity to schedule its work.
    await f.c.messages.get(f.m.id)
    assert.equal(page.messages[0].verified_my_choice_version, 0)
    assert.equal(page.messages[0].uiChoice.status, 'loading')
    await entered.promise
    assert.ok(f.requests.slice(before).some((r) => r.path.endsWith('/choices/query')))
    const completed = waitFor(f.c, 'messages.changed', (d) => d.conversationId === f.g.id)
    release.resolve()
    await completed
    assert.equal((await f.c.messages.get(f.m.id)).uiChoice.status, 'ready')
  },
)

test(
  'an older empty snapshot cannot overwrite an acknowledged vote when a page is reopened',
  { timeout: 10000 },
  async (t) => {
    const voteEntered = Promise.withResolvers(),
      voteRelease = Promise.withResolvers()
    const oldEntered = Promise.withResolvers(),
      oldRelease = Promise.withResolvers()
    const freshEntered = Promise.withResolvers(),
      freshRelease = Promise.withResolvers()
    let block = false,
      count = 0
    const f = await setup(t, {
      async vote() {
        voteEntered.resolve()
        await voteRelease.promise
      },
      async snapshot() {
        if (block) {
          count++
          if (count === 1) {
            oldEntered.resolve()
            await oldRelease.promise
          } else {
            freshEntered.resolve()
            await freshRelease.promise
          }
        }
      },
    })
    t.after(() => {
      voteRelease.resolve()
      oldRelease.resolve()
      freshRelease.resolve()
    })
    const idle = f.c.messages.observeUIWindow(f.g.id)
    t.after(idle)
    const voting = f.c.messages.vote({
      conversationId: f.g.id,
      messageId: f.m.id,
      optionIds: ['a'],
    })
    await voteEntered.promise
    block = true
    await f.c.device.setForeground(false)
    await f.c.device.setForeground(true)
    await oldEntered.promise
    voteRelease.resolve()
    await voting
    const confirmed = await f.c.messages.get(f.m.id)
    assert.equal(confirmed.verified_my_choice_version, 1)
    assert.deepEqual(confirmed.choice.my_option_ids, ['a'])
    f.w()
    await f.c.messages.get(f.m.id)
    const reopened = f.c.messages.observeUIWindow(f.g.id)
    t.after(reopened)
    await reopened.list({ conversationId: f.g.id })
    oldRelease.resolve()
    await freshEntered.promise
    const after = await f.c.messages.get(f.m.id)
    assert.equal(after.verified_my_choice_version, 1)
    assert.equal(after.ui_choice_needs_verification, true)
    assert.deepEqual(after.choice.my_option_ids, ['a'])
    const completed = waitFor(f.c, 'messages.changed', (d) => d.conversationId === f.g.id)
    freshRelease.resolve()
    await completed
    const final = await f.c.messages.get(f.m.id)
    assert.deepEqual(final.uiChoice, { answer: ['a'], status: 'ready' })
  },
)

test(
  'failed availability checks keep their version and pending marker through history replay and restart',
  { timeout: 10000 },
  async (t) => {
    let failing = false
    const f = await setup(t, {
      snapshot: () => (failing ? { statusCode: 503, code: 'network' } : undefined),
    })
    f.w()
    await f.c.messages.get(f.m.id)
    const window = f.c.messages.observeUIWindow(f.g.id)
    t.after(window)
    failing = true
    const failed = waitFor(
      f.c,
      'sync.failed',
      (d) => d.conversationId === f.g.id && d.code === 'network',
    )
    await window.list({ conversationId: f.g.id })
    await failed
    const before = await f.c.messages.get(f.m.id)
    assert.equal(before.verified_my_choice_version, 0)
    assert.equal(before.ui_choice_needs_verification, true)
    const failedReplay = waitFor(
      f.c,
      'sync.failed',
      (d) => d.conversationId === f.g.id && d.code === 'network',
    )
    const replay = await window.list({ conversationId: f.g.id, refresh: true })
    assert.equal(replay.messages[0].uiChoice.status, 'loading')
    assert.equal(replay.messages[0].verified_my_choice_version, 0)
    assert.equal(replay.messages[0].ui_choice_needs_verification, true)
    await failedReplay
    await f.c.close()
    const offline = await f.start(false)
    const cached = await offline.messages.get(f.m.id)
    assert.equal(cached.verified_my_choice_version, 0)
    assert.equal(cached.ui_choice_needs_verification, true)
    assert.ok(cached.ui_choice_check >= before.ui_choice_check)
    assert.equal(cached.uiChoice.status, 'loading')
    await offline.close()
    failing = false
    const restored = await f.start()
    const current = restored.messages.observeUIWindow(f.g.id)
    t.after(current)
    let changed = Promise.withResolvers()
    const stop = restored.subscribe((e) => {
      if (e.name === 'messages.changed') changed.resolve()
    })
    try {
      await current.list({ conversationId: f.g.id })
      for (;;) {
        const next = changed
        if ((await restored.messages.get(f.m.id)).uiChoice.status === 'ready') break
        await next.promise
        if (changed === next) changed = Promise.withResolvers()
      }
    } finally {
      stop()
    }
    assert.equal((await restored.messages.get(f.m.id)).verified_my_choice_version, 0)
  },
)
