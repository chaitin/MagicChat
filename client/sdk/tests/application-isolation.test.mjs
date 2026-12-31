import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, group, uid, waitFor } from './fixture.mjs'
test('IM account clients expose no application integration modules', async (t) => {
  const { start } = await fixture(t)
  const client = await start()
  for (const name of ['documents', 'meetings', 'modules', 'push', 'identity'])
    assert.equal(name in client, false, name)
})

test(
  'unknown service events cross an opaque application boundary',
  { timeout: 5000 },
  async (t) => {
    const { start, wss } = await fixture(t)
    const connected = new Promise((resolve) => wss.once('connection', resolve))
    const client = await start()
    const ws = await connected
    const event = new Promise((resolve) => {
      const stop = client.subscribe((e) => {
        if (e.name === 'application.event') {
          stop()
          resolve(e.data)
        }
      })
    })
    ws.send(
      JSON.stringify({
        v: 2,
        kind: 'event',
        stream: 'application',
        event: 'example.updated',
        payload: { version: 3 },
        private_transport_field: 'discard',
      }),
    )
    assert.deepEqual(await event, { event: 'example.updated', payload: { version: 3 } })
  },
)

for (const stream of ['personal_state', 'conversation_event']) {
  test(
    'unknown events cross the ' + stream + ' application boundary exactly once',
    { timeout: 5000 },
    async (t) => {
      const { start, wss, requests } = await fixture(t)
      const connected = new Promise((resolve) => wss.once('connection', resolve))
      const client = await start()
      const ws = await connected
      const received = []
      t.after(
        client.subscribe((e) => {
          if (e.name === 'application.event') received.push(e.data)
        }),
      )
      // notifyMeetingEvent publishes NewEvent; V2 selects personal_state by default.
      const sessionId = uid()
      const expected = [
        'rtc.invitation.created',
        'rtc.invitation.updated',
        'rtc.invitation.cancelled',
        'rtc.session.updated',
        'rtc.participant.updated',
        'rtc.connection.updated',
        'rtc.session.ended',
        'rtc.sync.required',
      ].map((event, index) => ({
        event,
        payload: { session_id: sessionId, version: index + 1, occurred_at: '2026-12-30T06:00:00Z' },
      }))
      // Application events may also carry a conversation ID; it does not make them IM events.
      expected.push({ event: 'example.updated', payload: { conversation_id: uid(), version: 3 } })
      const complete = waitFor(
        client,
        'application.event',
        (data) => data.event === 'example.updated',
      )
      for (const data of expected)
        ws.send(
          JSON.stringify({
            v: 2,
            kind: 'event',
            id: uid(),
            stream,
            ...data,
            private_transport_field: 'discard',
          }),
        )
      await complete
      assert.deepEqual(received, expected)
      assert.deepEqual(requests, [], 'application notifications must not start IM synchronization')
    },
  )
}

for (const [stream, event] of [
  ['personal_state', 'conversation.pin_updated'],
  ['conversation_event', 'message.updated'],
]) {
  test(
    stream + ' IM events still synchronize conversations without becoming application events',
    { timeout: 5000 },
    async (t) => {
      const state = group({ last_message_seq: 0 })
      const { start, wss } = await fixture(t, ({ path }) => {
        if (path === '/v2/sync/state') return { conversations: [{ ...state }] }
      })
      const connected = new Promise((resolve) => wss.once('connection', resolve))
      const client = await start()
      const ws = await connected
      assert.equal((await client.conversations.get(state.id)).pinned, false)
      const received = []
      t.after(
        client.subscribe((e) => {
          if (e.name === 'application.event') received.push(e.data)
        }),
      )
      state.pinned = true
      const synced = waitFor(client, 'sync.completed')
      ws.send(
        JSON.stringify({
          v: 2,
          kind: 'event',
          stream,
          event,
          conversation_id: state.id,
          payload: { conversation_id: state.id },
        }),
      )
      await synced
      assert.equal((await client.conversations.get(state.id)).pinned, true)
      assert.deepEqual(received, [])
    },
  )
}
