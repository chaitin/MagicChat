import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { fixture, group, message, waitFor } from './fixture.mjs'

async function waitForCalibration(client, conversationId, read) {
  let changed = Promise.withResolvers()
  let failed = false
  const stop = client.subscribe((event) => {
    if (
      (event.name === 'messages.changed' ||
        event.name === 'conversations.changed' ||
        event.name === 'sync.failed') &&
      (!event.data.conversationId || event.data.conversationId === conversationId)
    ) {
      if (event.name === 'sync.failed') failed = true
      changed.resolve()
    }
  })
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('UI calibration timed out')), 5000)
  })
  try {
    const page = await read()
    const ids = page.messages.filter((row) => row.uiChoice).map((row) => row.id)
    while (ids.length && !failed) {
      const next = changed
      const rows = await Promise.all(ids.map((id) => client.messages.get(id)))
      if (
        rows.every(
          (row) =>
            !row ||
            row.revoked_at ||
            (typeof row.verified_my_choice_version === 'number' &&
              row.ui_choice_needs_verification !== true),
        )
      )
        break
      await Promise.race([next.promise, timeout])
      if (changed === next) changed = Promise.withResolvers()
    }
    return page
  } finally {
    stop()
    clearTimeout(timer)
  }
}

async function calibratedList(client, query) {
  if (query.localOnly) return client.messages.list(query)
  const page = await waitForCalibration(client, query.conversationId, () =>
    client.messages.list(query),
  )
  return page.messages.some((row) => row.uiChoice)
    ? client.messages.list({ ...query, localOnly: true })
    : page
}

async function calibratedLocate(client, query) {
  await waitForCalibration(client, query.conversationId, () => client.messages.locate(query))
  // The active observation keeps this reread local after the background update.
  return client.messages.locate(query)
}

function observe(t, client, conversationId) {
  const release = client.messages.observeUIWindow(conversationId)
  t.after(release)
  return release
}

for (const code of ['forbidden', 'invalid_choice']) {
  test(`a definitive ${code} rejection releases a new UI vote and survives restart`, async (t) => {
    let rejecting = true
    const f = await choiceFixture(t, {
      vote(body) {
        return rejecting
          ? { statusCode: code === 'forbidden' ? 403 : 400, code }
          : {
              conversation_id: f.g.id,
              message_id: f.m.id,
              my_choice_version: 1,
              choice: { my_option_ids: body.option_ids },
            }
      },
    })
    const c = await f.start()
    await c.conversations.list()
    await calibratedList(c, { conversationId: f.g.id })
    await assert.rejects(
      c.messages.vote({ conversationId: f.g.id, messageId: f.m.id, optionIds: ['a'] }),
      { code },
    )
    assert.deepEqual((await c.messages.get(f.m.id)).uiChoice, { answer: [], status: 'ready' })
    await c.close()
    const restored = await f.start()
    await calibratedList(restored, { conversationId: f.g.id })
    assert.equal((await restored.messages.get(f.m.id)).uiChoice.pending, undefined)
    rejecting = false
    await restored.messages.vote({ conversationId: f.g.id, messageId: f.m.id, optionIds: ['b'] })
    assert.deepEqual((await restored.messages.get(f.m.id)).uiChoice, {
      answer: ['b'],
      status: 'ready',
    })
  })
}

test('a rejected retry cannot release an older uncertain UI vote', async (t) => {
  let code = 'network'
  const f = await choiceFixture(t, {
    vote: () => ({ statusCode: code === 'network' ? 503 : 403, code }),
  })
  const c = await f.start()
  await c.conversations.list()
  await calibratedList(c, { conversationId: f.g.id })
  const vote = (option) =>
    c.messages.vote({ conversationId: f.g.id, messageId: f.m.id, optionIds: [option] })
  await assert.rejects(vote('a'), { code: 'network' })
  code = 'forbidden'
  await assert.rejects(vote('a'), { code: 'forbidden' })
  assert.deepEqual((await c.messages.get(f.m.id)).uiChoice, {
    answer: [],
    pending: ['a'],
    status: 'confirming',
  })
  await assert.rejects(vote('b'), { code: 'choice_pending' })
})

test('only one UI submission can be in flight while a definitive rejection is resolved', async (t) => {
  const entered = Promise.withResolvers(),
    rejected = Promise.withResolvers()
  const f = await choiceFixture(t, {
    async vote() {
      entered.resolve()
      await rejected.promise
      return { statusCode: 403, code: 'forbidden' }
    },
  })
  t.after(() => rejected.resolve())
  const c = await f.start()
  await c.conversations.list()
  await calibratedList(c, { conversationId: f.g.id })
  const vote = () =>
    c.messages.vote({ conversationId: f.g.id, messageId: f.m.id, optionIds: ['a'] })
  const first = assert.rejects(vote(), { code: 'forbidden' })
  await entered.promise
  await assert.rejects(vote(), { code: 'choice_pending' })
  rejected.resolve()
  await first
  assert.equal((await c.messages.get(f.m.id)).uiChoice.status, 'ready')
})

for (const method of ['list', 'locate']) {
  test(
    `cached ${method} returns disabled choices while background calibration is blocked`,
    { timeout: 5000 },
    async (t) => {
      const entered = Promise.withResolvers(),
        unblock = Promise.withResolvers()
      let blocked = false
      const f = await choiceFixture(t, {
        async snapshot() {
          if (blocked) {
            entered.resolve()
            await unblock.promise
          }
        },
      })
      t.after(() => unblock.resolve())
      const c = await f.start()
      await c.conversations.list()
      const close = observe(t, c, f.g.id)
      await calibratedList(c, { conversationId: f.g.id })
      close()
      await c.conversations.get(f.g.id)
      observe(t, c, f.g.id)
      blocked = true
      let timer
      try {
        const read =
          method === 'list'
            ? c.messages.list({ conversationId: f.g.id })
            : c.messages.locate({ conversationId: f.g.id, messageId: f.m.id, before: 0, after: 0 })
        const page = await Promise.race([
          read,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('cached read waited for the network')), 1000)
          }),
        ])
        assert.equal(page.messages[0].uiChoice.status, 'loading')
        assert.equal(page.messages[0].verified_my_choice_version, 0)
        assert.equal(page.messages[0].ui_choice_needs_verification, true)
        await entered.promise
        await assert.rejects(
          c.messages.vote({ conversationId: f.g.id, messageId: f.m.id, optionIds: ['a'] }),
          { code: 'choice_unverified' },
        )
        const changed = waitFor(c, 'messages.changed', (d) => d.conversationId === f.g.id)
        unblock.resolve()
        await changed
        assert.equal((await c.messages.get(f.m.id)).uiChoice.status, 'ready')
      } finally {
        clearTimeout(timer)
      }
    },
  )
}

for (const observed of [false, true]) {
  test(`${observed ? 'closing the last window' : 'a one-shot query'} never enrolls later local-only reads in calibration`, async (t) => {
    const f = await choiceFixture(t)
    const c = await f.start()
    await c.conversations.list()
    const close = observed ? observe(t, c, f.g.id) : () => {}
    await calibratedList(c, { conversationId: f.g.id })
    close()
    await c.conversations.get(f.g.id)
    await c.messages.list({ conversationId: f.g.id, localOnly: true })
    const before = f.requests.length
    f.answerElsewhere()
    await c.sync({ conversationIds: [f.g.id] })
    assert.equal(
      f.requests.slice(before).filter((r) => r.path.endsWith('/choices/query')).length,
      0,
    )
    assert.deepEqual((await c.messages.get(f.m.id)).choice.my_option_ids, [])
  })
}

test('closing a window discards its delayed snapshot and a new window calibrates independently', async (t) => {
  const entered = Promise.withResolvers(),
    unblock = Promise.withResolvers()
  let blocked = true
  const f = await choiceFixture(t, {
    async snapshot() {
      if (blocked) {
        entered.resolve()
        await unblock.promise
      }
    },
  })
  t.after(() => unblock.resolve())
  const c = await f.start()
  await c.conversations.list()
  const close = observe(t, c, f.g.id)
  await c.messages.list({ conversationId: f.g.id })
  await entered.promise
  close()
  await c.conversations.get(f.g.id)
  f.answerElsewhere()
  unblock.resolve()
  // Explicit sync also waits behind the old background operation's lock.
  await c.sync({ conversationIds: [f.g.id] })
  assert.equal((await c.messages.get(f.m.id)).ui_choice_needs_verification, true)
  blocked = false
  observe(t, c, f.g.id)
  const page = await calibratedList(c, { conversationId: f.g.id })
  assert.deepEqual(page.messages[0].uiChoice.answer, ['a'])
})

test('rereading an observed locate window does not schedule another availability check', async (t) => {
  const f = await choiceFixture(t)
  const c = await f.start()
  await c.conversations.list()
  observe(t, c, f.g.id)
  await calibratedList(c, { conversationId: f.g.id })
  const before = f.requests.length
  for (let i = 0; i < 3; i++) {
    const page = await c.messages.locate({
      conversationId: f.g.id,
      messageId: f.m.id,
      before: 0,
      after: 0,
    })
    assert.equal(page.messages[0].uiChoice.status, 'ready')
  }
  assert.equal(f.requests.length, before)
})

async function choiceFixture(t, hooks = {}) {
  const g = group({ last_message_seq: 1, my_choice_version: 0 })
  const m = message(g.id, 1)
  m.body = {
    type: 'ui',
    version: 1,
    blocks: [
      {
        type: 'choice',
        title: '何时？',
        selection: 'single',
        options: [
          { id: 'a', label: '今天' },
          { id: 'b', label: '明天' },
        ],
      },
    ],
  }
  m.choice = { my_option_ids: [] }
  let answer = []
  let availability = 'active'
  const f = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/choices/query')) {
      await hooks.snapshot?.()
      return {
        conversation_id: g.id,
        my_choice_version: g.my_choice_version,
        snapshots: body.message_ids.map((message_id) => ({
          message_id,
          status: availability,
          choice: { my_option_ids: answer },
        })),
      }
    }
    if (path.endsWith('/choice-response')) return hooks.vote?.(body)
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
  })
  return {
    ...f,
    g,
    m,
    setAvailability(status) {
      availability = status
    },
    answerElsewhere() {
      answer = ['a']
      g.my_choice_version++
    },
  }
}

for (const status of ['deleted', 'revoked']) {
  test(
    `UI ${status} snapshots retire held image and icon resources through the SDK lifecycle`,
    { timeout: 15000 },
    async (t) => {
      const f = await choiceFixture(t)
      const image = crypto.randomUUID(),
        icon = crypto.randomUUID()
      f.m.body.blocks.push(
        { type: 'image', file_id: image, alt: '图片', width: 1, height: 1 },
        { type: 'link', title: '入口', url: 'https://example.com', icon_file_id: icon },
      )
      const first = await f.start()
      await first.conversations.list()
      await calibratedList(first, { conversationId: f.g.id })
      await first.close()
      const account = join(f.directory, readdirSync(f.directory)[0])
      mkdirSync(join(account, 'attachments'), { recursive: true })
      const db = new DatabaseSync(join(account, 'client.db'))
      for (const file of [image, icon]) {
        writeFileSync(join(account, 'attachments', file), 'hello')
        db.prepare('INSERT INTO attachments VALUES(?,5,0,0)').run(file)
      }
      db.close()
      const c = await f.start()
      observe(t, c, f.g.id)
      const held = await Promise.all([image, icon].map((file) => c.attachments.acquire(file)))
      t.after(async () => {
        for (const handle of held) await handle.release()
      })
      const expired = Promise.all(
        [image, icon].map((file) =>
          waitFor(
            c,
            'attachment.changed',
            (event) => event.fileId === file && event.status === 'expired',
          ),
        ),
      )
      f.setAvailability(status)
      const page = await calibratedList(c, { conversationId: f.g.id })
      assert.equal(page.messages.length, 0)
      await expired
      assert.equal(await c.messages.get(f.m.id), null)
      for (const handle of held) {
        assert.equal(existsSync(fileURLToPath(handle.localUri)), false)
        await assert.rejects(c.attachments.acquire(handle.fileId), {
          code: 'attachment_unavailable',
        })
      }
    },
  )
}

test('closing the last display window retires choices while another window keeps them live', async (t) => {
  const f = await choiceFixture(t)
  const c = await f.start()
  await c.conversations.list()
  const first = c.messages.observeUIWindow(f.g.id)
  const second = c.messages.observeUIWindow(f.g.id)
  await waitForCalibration(c, f.g.id, () => second.list({ conversationId: f.g.id }))
  first()
  f.answerElsewhere()
  await c.sync({ conversationIds: [f.g.id] })
  assert.deepEqual((await c.messages.get(f.m.id)).choice.my_option_ids, ['a'])
  second()
  // Flush the asynchronous close command before starting explicit sync.
  await c.messages.get(f.m.id)
  const before = f.requests.length
  f.answerElsewhere()
  await c.sync({ conversationIds: [f.g.id] })
  assert.equal(f.requests.slice(before).filter((r) => r.path.endsWith('/choices/query')).length, 0)
  const reopen = c.messages.observeUIWindow(f.g.id)
  await calibratedList(c, { conversationId: f.g.id })
  assert.equal((await c.messages.get(f.m.id)).verified_my_choice_version, 2)
  reopen()
})

for (const failure of ['network', 'identity', 'answer']) {
  test(`uncertain UI vote survives ${failure} and a cache restart, allowing only the same retry`, async (t) => {
    const g = group({ last_message_seq: 1, my_choice_version: 0 })
    const m = message(g.id, 1)
    m.body = {
      type: 'ui',
      version: 1,
      blocks: [
        {
          type: 'choice',
          title: '何时？',
          selection: 'single',
          options: [
            { id: 'a', label: '今天' },
            { id: 'b', label: '明天' },
          ],
        },
      ],
    }
    let failing = true
    const f = await fixture(t, ({ path, body }) => {
      if (path.endsWith('/state')) return { conversations: [g] }
      if (path.endsWith('/choices/query'))
        return {
          conversation_id: g.id,
          my_choice_version: 0,
          snapshots: body.message_ids.map((message_id) => ({
            message_id,
            status: 'active',
            choice: { my_option_ids: [] },
          })),
        }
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
      if (path.endsWith('/choice-response')) {
        if (failing && failure === 'network')
          return { statusCode: 503, code: 'temporarily_unavailable' }
        return {
          conversation_id: failing && failure === 'identity' ? crypto.randomUUID() : g.id,
          message_id: m.id,
          my_choice_version: 1,
          choice: {
            my_option_ids: failing && failure === 'answer' ? ['unknown'] : body.option_ids,
          },
        }
      }
    })
    const before = await f.start()
    await before.conversations.list()
    await calibratedList(before, { conversationId: g.id })
    await assert.rejects(
      before.messages.vote({ conversationId: g.id, messageId: m.id, optionIds: ['a'] }),
    )
    assert.deepEqual((await before.messages.get(m.id)).uiChoice, {
      answer: [],
      status: 'confirming',
      pending: ['a'],
    })
    await before.close()
    const after = await f.start()
    await calibratedList(after, { conversationId: g.id })
    const count = f.requests.length
    await assert.rejects(
      after.messages.vote({ conversationId: g.id, messageId: m.id, optionIds: ['b'] }),
      { code: 'choice_pending' },
    )
    assert.equal(f.requests.length, count)
    failing = false
    await after.messages.vote({ conversationId: g.id, messageId: m.id, optionIds: ['a'] })
    assert.deepEqual((await after.messages.get(m.id)).uiChoice, { answer: ['a'], status: 'ready' })
  })
}

test(
  'local-only choice reads return immediately without state or snapshot requests',
  { timeout: 5000 },
  async (t) => {
    const f = await choiceFixture(t)
    const c = await f.start()
    observe(t, c, f.g.id)
    await c.conversations.list()
    await calibratedList(c, { conversationId: f.g.id })
    f.answerElsewhere()
    // Make the cached verification stale without allowing a message-window refresh.
    await c.conversations.get(f.g.id, { refresh: true })
    const before = f.requests.length
    const page = await calibratedList(c, { conversationId: f.g.id, localOnly: true })
    assert.deepEqual(page.messages[0].choice.my_option_ids, [])
    assert.equal(f.requests.length, before)
  },
)

test('reopening a cached UI window refreshes private version after a missed hint', async (t) => {
  const f = await choiceFixture(t)
  const c = await f.start()
  const close = observe(t, c, f.g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: f.g.id })
  f.answerElsewhere()
  close()
  await c.conversations.get(f.g.id)
  observe(t, c, f.g.id)
  const before = f.requests.length
  const page = await calibratedList(c, { conversationId: f.g.id })
  assert.deepEqual(page.messages[0].choice.my_option_ids, ['a'])
  assert.equal(page.messages[0].verified_my_choice_version, 1)
  assert.deepEqual(
    f.requests.slice(before).map((r) => r.path),
    ['/v2/sync/state', `/conversations/${f.g.id}/messages/choices/query`],
  )
})

test('UI window activation also applies an advanced history visibility boundary', async (t) => {
  const g = group({ last_message_seq: 3, my_choice_version: 0 })
  const rows = [1, 2, 3].map((seq) => message(g.id, seq))
  rows[1].body = {
    type: 'ui',
    version: 1,
    blocks: [
      {
        type: 'choice',
        title: '何时？',
        selection: 'single',
        options: [
          { id: 'a', label: '今天' },
          { id: 'b', label: '明天' },
        ],
      },
    ],
  }
  const { start } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/choices/query'))
      return {
        conversation_id: g.id,
        my_choice_version: 0,
        snapshots: body.message_ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: { my_option_ids: [] },
        })),
      }
    if (path.endsWith('/messages'))
      return {
        conversations: [
          {
            id: g.id,
            messages: rows,
            page: { has_more_before: false, next_seq: 3, through_seq: 3 },
          },
        ],
      }
  })
  const c = await start()
  const close = observe(t, c, g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: g.id })
  close()
  await c.conversations.get(g.id)
  observe(t, c, g.id)
  g.history_visible_from_seq = 3
  const page = await calibratedList(c, { conversationId: g.id })
  assert.deepEqual(
    page.messages.map((m) => m.id),
    [rows[2].id],
  )
  assert.equal(await c.messages.get(rows[0].id), null)
})

for (const failure of ['network', 'bad_response']) {
  for (const operation of ['list', 'locate-visible', 'locate-hidden']) {
    test(`${operation} reapplies visibility when choice calibration fails with ${failure}`, async (t) => {
      const g = group({ last_message_seq: 3, my_choice_version: 0 })
      const rows = [1, 2, 3].map((seq) => message(g.id, seq))
      rows[2].body = {
        type: 'ui',
        version: 1,
        blocks: [
          {
            type: 'choice',
            title: '何时？',
            selection: 'single',
            options: [
              { id: 'a', label: '今天' },
              { id: 'b', label: '明天' },
            ],
          },
        ],
      }
      let failing = false,
        failures = 0
      const { start } = await fixture(t, ({ path, body }) => {
        if (path.endsWith('/state')) return { conversations: [g] }
        if (path.endsWith('/choices/query')) {
          if (failing) {
            failures++
            return failure === 'network'
              ? { statusCode: 503, code: 'network' }
              : { conversation_id: g.id, my_choice_version: 1, snapshots: [] }
          }
          return {
            conversation_id: g.id,
            my_choice_version: 0,
            snapshots: body.message_ids.map((message_id) => ({
              message_id,
              status: 'active',
              choice: { my_option_ids: [] },
            })),
          }
        }
        if (path.endsWith('/messages')) {
          const q = body.conversations[0]
          const matching = rows.filter(
            (m) =>
              m.seq >= g.history_visible_from_seq &&
              (q.after_seq != null ? m.seq > q.after_seq : m.seq < (q.before_seq ?? Infinity)),
          )
          return {
            conversations: [
              {
                id: g.id,
                messages:
                  q.after_seq != null ? matching.slice(0, q.limit) : matching.slice(-q.limit),
                page: {
                  has_more_before: false,
                  has_more_after: false,
                  next_seq: 3,
                  through_seq: 3,
                },
              },
            ],
          }
        }
      })
      const c = await start()
      const close = observe(t, c, g.id)
      await c.conversations.list()
      await calibratedList(c, { conversationId: g.id })
      close()
      await c.conversations.get(g.id)
      observe(t, c, g.id)
      g.history_visible_from_seq = 3
      g.my_choice_version = 1
      failing = true
      if (operation === 'locate-hidden') {
        await assert.rejects(
          calibratedLocate(c, { conversationId: g.id, seq: 1, before: 0, after: 2 }),
          { code: 'message_unavailable' },
        )
      } else {
        const page =
          operation === 'list'
            ? await calibratedList(c, { conversationId: g.id })
            : await calibratedLocate(c, { conversationId: g.id, seq: 3, before: 2, after: 0 })
        assert.deepEqual(
          page.messages.map((m) => m.seq),
          [3],
        )
        if (operation === 'locate-visible') assert.equal(page.targetIndex, 0)
      }
      assert.equal(failures, 1)
      assert.equal(await c.messages.get(rows[0].id), null)
    })
  }
}

test('local UI search indexes all public block fields and excludes private answers and IDs', async (t) => {
  const g = group({ last_message_seq: 1, my_choice_version: 0 })
  const m = message(g.id, 1)
  const fileId = '11111111-1111-4111-8111-111111111111'
  m.body = {
    type: 'ui',
    version: 1,
    blocks: [
      { type: 'text', text: 'uniqueneedle' },
      { type: 'markdown', text: '**markdownneedle**' },
      {
        type: 'row',
        items: [
          { type: 'link', title: 'linkneedle', url: 'https://example.com/urlneedle' },
          { type: 'button', title: 'buttonneedle', url: 'https://example.com/button' },
        ],
      },
      { type: 'image', file_id: fileId, width: 100, height: 100, alt: 'imageneedle' },
      {
        type: 'choice',
        title: 'choiceneedle',
        selection: 'single',
        options: [
          { id: 'privateoptionid', label: 'optionneedle' },
          { id: 'b', label: 'Other' },
        ],
      },
    ],
  }
  const { start } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/choices/query'))
      return {
        conversation_id: g.id,
        my_choice_version: 0,
        snapshots: body.message_ids.map((message_id) => ({
          message_id,
          status: 'active',
          choice: { my_option_ids: ['privateoptionid'] },
        })),
      }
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
  })
  const c = await start()
  const close = observe(t, c, g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: g.id })
  for (const keyword of [
    'uniqueneedle',
    'markdownneedle',
    'linkneedle',
    'urlneedle',
    'buttonneedle',
    'imageneedle',
    'choiceneedle',
    'optionneedle',
  ]) {
    assert.deepEqual(
      (await c.messages.search({ keyword })).items.map((m) => m.id),
      [m.id],
      keyword,
    )
  }
  for (const keyword of ['privateoptionid', fileId])
    assert.deepEqual((await c.messages.search({ keyword })).items, [], keyword)
})

for (const depth of [1, 2, 5]) {
  test(`synced UI forwards remain searchable inside ${depth} forward envelopes`, async (t) => {
    const g = group({ last_message_seq: 1 })
    const m = message(g.id, 1)
    const wrap = (body) => ({
      type: 'forward_bundle',
      item_count: 1,
      items: [
        {
          body,
          sender_name: '原应用',
          sender_type: 'app',
          sent_at: m.created_at,
          summary: '摘要不含关键词',
        },
      ],
    })
    m.body = {
      type: 'ui',
      version: 1,
      blocks: [
        { type: 'text', text: 'uniqueforwardneedle' },
        {
          type: 'row',
          items: [
            {
              type: 'button',
              title: 'publicbuttonneedle',
              url: 'https://example.com/publicurlneedle',
            },
            { type: 'text', text: 'publicnestedneedle' },
          ],
        },
      ],
    }
    for (let i = 0; i < depth; i++) m.body = wrap(m.body)
    const { start } = await fixture(t, ({ path }) => {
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
    })
    const c = await start()
    const close = observe(t, c, g.id)
    await c.conversations.list()
    await calibratedList(c, { conversationId: g.id })
    for (const keyword of [
      'uniqueforwardneedle',
      'publicbuttonneedle',
      'publicurlneedle',
      'publicnestedneedle',
    ])
      assert.deepEqual(
        (await c.messages.search({ keyword })).items.map((item) => item.id),
        [m.id],
        keyword,
      )
    await c.close()
    const offline = await start(false)
    assert.deepEqual(
      (await offline.messages.search({ keyword: 'uniqueforwardneedle' })).items.map(
        (item) => item.id,
      ),
      [m.id],
    )
  })
}

test(
  'connected clients reconcile loaded choices periodically without realtime hints',
  { timeout: 10000 },
  async (t) => {
    const f = await choiceFixture(t)
    const connected = once(f.wss, 'connection')
    const c = await f.start()
    observe(t, c, f.g.id)
    const [ws] = await connected
    const synced = waitFor(c, 'sync.completed')
    ws.send(
      JSON.stringify({ v: 2, kind: 'event', stream: 'system', event: 'system.ready', payload: {} }),
    )
    await synced
    await calibratedList(c, { conversationId: f.g.id })
    f.answerElsewhere()
    await waitForCalibration(c, f.g.id, () =>
      c.messages.list({ conversationId: f.g.id, localOnly: true }).then(async (page) => {
        const changed = waitFor(c, 'messages.changed', (d) => d.conversationId === f.g.id)
        await changed
        return page
      }),
    )
    assert.equal(ws.readyState, 1)
    assert.deepEqual((await c.messages.get(f.m.id)).choice.my_option_ids, ['a'])
  },
)

test('UI private version calibrates a loaded answer while public sequences remain unchanged', async (t) => {
  const g = group({ last_message_seq: 1, my_choice_version: 0 })
  const m = message(g.id, 1)
  m.summary = '服务器摘要'
  m.body = {
    type: 'ui',
    version: 1,
    blocks: [
      {
        type: 'choice',
        title: '何时？',
        selection: 'single',
        options: [
          { id: 'a', label: '今天' },
          { id: 'b', label: '明天' },
        ],
      },
    ],
  }
  m.choice = { my_option_ids: [] }
  let answer = []
  const { start } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/choices/query'))
      return {
        conversation_id: g.id,
        my_choice_version: g.my_choice_version,
        snapshots: body.message_ids.map((id) => ({
          message_id: id,
          status: 'active',
          choice: { my_option_ids: answer },
        })),
      }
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
  })
  const c = await start()
  const close = observe(t, c, g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: g.id })
  assert.deepEqual((await c.messages.get(m.id)).choice.my_option_ids, [])
  answer = ['a']
  g.my_choice_version = 1
  await c.sync({ conversationIds: [g.id] })
  const updated = await c.messages.get(m.id)
  assert.deepEqual(updated.choice.my_option_ids, ['a'])
  assert.equal(updated.verified_my_choice_version, 1)
  assert.equal(updated.summary, '服务器摘要')
})

for (const version of [1, 2]) {
  test(`UI v${version} records preserve the complete fallback while previews stay short`, async (t) => {
    const g = group({ last_message_seq: 1 })
    const m = message(g.id, 1)
    m.summary = '应保留的正文😀'.repeat(20) + '\n最后一行'
    m.body = { type: 'ui', version, blocks: [{ type: 'text', text: '应用正文' }] }
    g.last_message = m
    const { start, requests } = await fixture(t, ({ path }) => {
      if (path.endsWith('/state')) return { conversations: [g] }
      if (path.endsWith('/messages'))
        return {
          conversations: [{
            id: g.id, messages: [m],
            page: { has_more_before: false, next_seq: 1, through_seq: 1 },
          }],
        }
    })
    const preview = Array.from(m.summary.replace(/\s+/g, ' ')).slice(0, 100).join('') + '…'
    const online = await start()
    await online.conversations.list()
    assert.equal((await online.messages.list({ conversationId: g.id })).messages[0].summary, m.summary)
    const checkRecords = async (client) => {
      const rows = [
        await client.messages.get(m.id),
        (await client.messages.list({ conversationId: g.id, localOnly: true })).messages[0],
        (await client.messages.locate({ conversationId: g.id, messageId: m.id })).messages[0],
      ]
      for (const row of rows) {
        assert.equal(row.summary, m.summary)
        assert.equal(row.parsedBody.type, version === 1 ? 'ui' : 'unknown')
      }
      assert.equal((await client.conversations.get(g.id)).lastMessage.summary, preview)
    }
    await checkRecords(online)
    await online.close()
    const offline = await start(false)
    const before = requests.length
    await checkRecords(offline)
    assert.equal(requests.length, before)
    await offline.close()
    const refreshed = await start()
    m.revoked_at = '2026-12-16T00:00:00Z'
    await refreshed.messages.list({ conversationId: g.id, refresh: true })
    const revoked = await refreshed.messages.get(m.id)
    assert.equal(revoked.summary, '该消息已被撤回')
    assert.equal(revoked.body, undefined)
    assert.equal(revoked.parsedBody, undefined)
  })
}

test('UI body and summary survive reopening the persistent cache offline', async (t) => {
  const g = group({ last_message_seq: 1 })
  const m = message(g.id, 1)
  m.summary = '历史应用消息'
  m.body = { type: 'ui', version: 1, blocks: [{ type: 'text', text: '升级后完整正文' }] }
  const { start } = await fixture(t, ({ path }) => {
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
  })
  const before = await start()
  await before.conversations.list()
  await calibratedList(before, { conversationId: g.id })
  await before.close()
  const after = await start(false)
  const restored = await after.messages.get(m.id)
  assert.deepEqual(restored.body, m.body)
  assert.equal(restored.summary, m.summary)
})

for (const status of ['revoked', 'deleted']) {
  for (const operation of ['list', 'locate-neighbor', 'locate-unavailable']) {
    test(`reopening a verified ${operation} window removes ${status} choices at the same private version`, async (t) => {
      const g = group({ last_message_seq: 3, my_choice_version: 0 })
      const rows = [1, 2, 3].map((seq) => message(g.id, seq))
      rows[0].body = {
        type: 'ui',
        version: 1,
        blocks: [
          {
            type: 'choice',
            title: '何时？',
            selection: 'single',
            options: [
              { id: 'a', label: '今天' },
              { id: 'b', label: '明天' },
            ],
          },
        ],
      }
      let unavailable = false
      const { start, requests } = await fixture(t, ({ path, body }) => {
        if (path.endsWith('/state')) return { conversations: [g] }
        if (path.endsWith('/choices/query'))
          return {
            conversation_id: g.id,
            my_choice_version: 0,
            snapshots: body.message_ids.map((message_id) =>
              unavailable
                ? { message_id, status }
                : { message_id, status: 'active', choice: { my_option_ids: [] } },
            ),
          }
        if (path.endsWith('/messages')) {
          const q = body.conversations[0]
          const matching = rows.filter(
            (m) =>
              m.seq >= g.history_visible_from_seq &&
              (q.after_seq != null ? m.seq > q.after_seq : m.seq < (q.before_seq ?? Infinity)),
          )
          return {
            conversations: [
              {
                id: g.id,
                messages:
                  q.after_seq != null ? matching.slice(0, q.limit) : matching.slice(-q.limit),
                page: {
                  has_more_before: false,
                  has_more_after: false,
                  next_seq: 3,
                  through_seq: 3,
                },
              },
            ],
          }
        }
      })
      const c = await start()
      const close = observe(t, c, g.id)
      await c.conversations.list()
      const before = await calibratedList(c, { conversationId: g.id })
      assert.equal(before.messages[0].verified_my_choice_version, 0)
      unavailable = true
      close()
      await c.conversations.get(g.id)
      observe(t, c, g.id)
      const count = requests.length
      const local = await calibratedList(c, { conversationId: g.id, localOnly: true })
      assert.equal(local.messages.length, 3)
      assert.equal(requests.length, count)
      if (operation === 'locate-unavailable') {
        await assert.rejects(
          calibratedLocate(c, { conversationId: g.id, seq: 1, before: 0, after: 2 }),
          { code: 'message_unavailable' },
        )
      } else {
        const page =
          operation === 'list'
            ? await calibratedList(c, { conversationId: g.id })
            : await calibratedLocate(c, { conversationId: g.id, seq: 2, before: 1, after: 1 })
        assert.deepEqual(
          page.messages.map((m) => m.id),
          [rows[1].id, rows[2].id],
        )
        if (operation === 'locate-neighbor') assert.equal(page.targetIndex, 0)
      }
      assert.deepEqual(
        requests.slice(count).map((r) => r.path),
        ['/v2/sync/state', `/conversations/${g.id}/messages/choices/query`],
      )
      assert.equal(await c.messages.get(rows[0].id), null)
      await c.close()
      const offline = await start(false)
      assert.equal(await offline.messages.get(rows[0].id), null)
    })
  }

  for (const operation of ['list', 'locate-neighbor', 'locate-unavailable']) {
    test('UI ' + status + ' calibration removes stale bodies from ' + operation, async (t) => {
      const g = group({ last_message_seq: 3, my_choice_version: 0 })
      const rows = [1, 2, 3].map((seq) => message(g.id, seq))
      for (const m of [rows[0], rows[2]]) {
        m.body = {
          type: 'ui',
          version: 1,
          blocks: [
            {
              type: 'choice',
              title: '何时？',
              selection: 'single',
              options: [
                { id: 'a', label: '今天' },
                { id: 'b', label: '明天' },
              ],
            },
          ],
        }
        m.choice = { my_option_ids: [] }
      }
      const { start } = await fixture(t, ({ path, body }) => {
        if (path.endsWith('/state')) return { conversations: [g] }
        if (path.endsWith('/choices/query'))
          return {
            conversation_id: g.id,
            my_choice_version: 0,
            snapshots: body.message_ids.map((message_id) =>
              message_id === rows[0].id
                ? { message_id, status }
                : { message_id, status: 'active', choice: { my_option_ids: [] } },
            ),
          }
        if (path.endsWith('/messages')) {
          const q = body.conversations[0]
          const matching = rows.filter(
            (m) =>
              m.seq >= g.history_visible_from_seq &&
              (q.after_seq != null ? m.seq > q.after_seq : m.seq < (q.before_seq ?? Infinity)),
          )
          const messages =
            q.after_seq != null ? matching.slice(0, q.limit) : matching.slice(-q.limit)
          return {
            conversations: [
              {
                id: g.id,
                messages,
                page: {
                  has_more_before: false,
                  has_more_after: false,
                  next_seq: 3,
                  through_seq: 3,
                },
              },
            ],
          }
        }
      })
      const c = await start()
      const close = observe(t, c, g.id)
      await c.conversations.list()
      if (operation === 'locate-unavailable') {
        await assert.rejects(
          calibratedLocate(c, { conversationId: g.id, seq: 1, before: 0, after: 2 }),
          { code: 'message_unavailable' },
        )
      } else {
        const page =
          operation === 'list'
            ? await calibratedList(c, { conversationId: g.id })
            : await calibratedLocate(c, { conversationId: g.id, seq: 2, before: 1, after: 1 })
        assert.deepEqual(
          page.messages.map((m) => m.id),
          [rows[1].id, rows[2].id],
        )
        if (operation === 'locate-neighbor') assert.equal(page.targetIndex, 0)
      }
      assert.equal(await c.messages.get(rows[0].id), null)
    })
  }
}

async function pagedChoices(t, { count = 6, choiceSeqs = [6] } = {}) {
  const g = group({ last_message_seq: count, my_choice_version: 0 })
  const rows = Array.from({ length: count }, (_, index) => message(g.id, index + 1))
  for (const seq of choiceSeqs) {
    rows[seq - 1].body = {
      type: 'ui',
      version: 1,
      blocks: [
        {
          type: 'choice',
          title: '何时？',
          selection: 'single',
          options: [
            { id: 'a', label: '今天' },
            { id: 'b', label: '明天' },
          ],
        },
      ],
    }
    rows[seq - 1].choice = { my_option_ids: [] }
  }
  let unavailable = new Set()
  const f = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/choices/query'))
      return {
        conversation_id: g.id,
        my_choice_version: g.my_choice_version,
        snapshots: body.message_ids.map((message_id) =>
          unavailable.has(message_id)
            ? { message_id, status: 'deleted' }
            : {
                message_id,
                status: 'active',
                choice: { my_option_ids: g.my_choice_version > 0 ? ['a'] : [] },
              },
        ),
      }
    if (path.endsWith('/messages')) {
      const q = body.conversations[0]
      const matching = rows.filter(
        (m) =>
          !unavailable.has(m.id) &&
          (q.seqs
            ? q.seqs.includes(m.seq)
            : q.after_seq != null
              ? m.seq > q.after_seq && m.seq <= (q.through_seq ?? count)
              : m.seq < (q.before_seq ?? Infinity)),
      )
      const messages = q.seqs
        ? matching
        : q.after_seq != null
          ? matching.slice(0, q.limit ?? 50)
          : matching.slice(-(q.limit ?? 50))
      return {
        conversations: [
          {
            id: g.id,
            messages,
            page: {
              has_more_before: messages.length > 0 && messages[0].seq > 1,
              has_more_after: messages.length > 0 && messages.at(-1).seq < count,
              next_seq: messages.at(-1)?.seq ?? q.through_seq ?? count,
              through_seq: q.through_seq ?? count,
            },
          },
        ],
      }
    }
  })
  return {
    ...f,
    g,
    rows,
    remove(id) {
      unavailable.add(id)
    },
  }
}

for (const page of ['older-text', 'older-choice', 'after-text', 'locate-text']) {
  test(`loading ${page} preserves choice synchronization for the retained newest page`, async (t) => {
    const f = await pagedChoices(t, { choiceSeqs: page === 'older-choice' ? [2, 6] : [6] })
    const c = await f.start()
    observe(t, c, f.g.id)
    await c.conversations.list()
    const newest = await calibratedList(c, { conversationId: f.g.id, limit: 2 })
    assert.deepEqual(
      newest.messages.map((m) => m.seq),
      [5, 6],
    )
    if (page === 'older-choice')
      await calibratedList(c, { conversationId: f.g.id, beforeSeq: 3, limit: 2 })
    else if (page === 'after-text')
      await calibratedList(c, { conversationId: f.g.id, afterSeq: 2, limit: 2 })
    else if (page === 'locate-text')
      await calibratedLocate(c, { conversationId: f.g.id, seq: 4, before: 0, after: 0 })
    else await calibratedList(c, { conversationId: f.g.id, beforeSeq: 5, limit: 2 })
    const before = f.requests.length
    f.g.my_choice_version = 1
    const report = await c.sync({ conversationIds: [f.g.id] })
    assert.deepEqual(report.failed, [])
    assert.deepEqual((await c.messages.get(f.rows[5].id)).choice.my_option_ids, ['a'])
    const checked = f.requests
      .slice(before)
      .filter((r) => r.path.endsWith('/choices/query'))
      .flatMap((r) => r.body.message_ids)
    const expected = page === 'older-choice' ? [f.rows[1].id, f.rows[5].id] : [f.rows[5].id]
    assert.deepEqual(checked.sort(), expected.sort())
    assert.equal(new Set(checked).size, checked.length)
  })
}

test('overlapping loaded UI pages deduplicate choices, preserve unloaded history and keep query batches bounded', async (t) => {
  const f = await pagedChoices(t, {
    count: 205,
    choiceSeqs: Array.from({ length: 205 }, (_, i) => i + 1),
  })
  const c = await f.start()
  observe(t, c, f.g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: f.g.id, limit: 100 })
  const beforeOlder = f.requests.length
  await calibratedList(c, { conversationId: f.g.id, beforeSeq: 106, limit: 100 })
  const opened = f.requests.slice(beforeOlder).filter((r) => r.path.endsWith('/choices/query'))
  assert.equal(opened.length, 1, 'opening a page must not reverify every retained page')
  assert.deepEqual(
    opened[0].body.message_ids.sort(),
    f.rows
      .slice(5, 105)
      .map((m) => m.id)
      .sort(),
  )
  const before = f.requests.length
  await calibratedList(c, { conversationId: f.g.id, beforeSeq: 106, limit: 100, localOnly: true })
  assert.equal(f.requests.length, before)
  f.g.my_choice_version = 1
  assert.deepEqual((await c.sync({ conversationIds: [f.g.id] })).failed, [])
  const queries = f.requests.slice(before).filter((r) => r.path.endsWith('/choices/query'))
  assert.equal(queries.length, 2)
  assert.ok(queries.every((r) => r.body.message_ids.length <= 100))
  const ids = queries.flatMap((r) => r.body.message_ids)
  assert.equal(ids.length, 200)
  assert.equal(new Set(ids).size, 200)
  assert.deepEqual(
    ids.sort(),
    f.rows
      .slice(5)
      .map((m) => m.id)
      .sort(),
  )
  assert.deepEqual((await c.messages.get(f.rows[204].id)).choice.my_option_ids, ['a'])
  assert.deepEqual((await c.messages.get(f.rows[5].id)).choice.my_option_ids, ['a'])
  assert.equal(await c.messages.get(f.rows[0].id), null)
})

test('removed choices are retired from tracking while other loaded pages stay synchronized', async (t) => {
  const f = await pagedChoices(t, { choiceSeqs: [2, 6] })
  const c = await f.start()
  const close = observe(t, c, f.g.id)
  await c.conversations.list()
  await calibratedList(c, { conversationId: f.g.id, limit: 2 })
  close()
  await c.conversations.get(f.g.id)
  observe(t, c, f.g.id)
  f.remove(f.rows[5].id)
  const latest = await calibratedList(c, { conversationId: f.g.id, limit: 2 })
  assert.deepEqual(
    latest.messages.map((m) => m.seq),
    [5],
  )
  await calibratedList(c, { conversationId: f.g.id, beforeSeq: 3, limit: 2 })
  const before = f.requests.length
  f.g.my_choice_version = 1
  assert.deepEqual((await c.sync({ conversationIds: [f.g.id] })).failed, [])
  const ids = f.requests
    .slice(before)
    .filter((r) => r.path.endsWith('/choices/query'))
    .flatMap((r) => r.body.message_ids)
  assert.deepEqual(ids, [f.rows[1].id])
  assert.equal(await c.messages.get(f.rows[5].id), null)
})
