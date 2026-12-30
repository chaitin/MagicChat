import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
test('IM account clients expose no application integration modules', async t => {
 const { start } = await fixture(t)
 const client = await start()
 for (const name of ['documents','meetings','modules','push','identity']) assert.equal(name in client, false, name)
})

test('unknown service events cross an opaque application boundary', { timeout: 5000 }, async t => {
 const { start, wss } = await fixture(t)
 const connected = new Promise(resolve => wss.once('connection', resolve))
 const client = await start()
 const ws = await connected
 const event = new Promise(resolve => {
  const stop = client.subscribe(e => {
   if (e.name === 'application.event') { stop(); resolve(e.data) }
  })
 })
 ws.send(JSON.stringify({ v: 2, kind: 'event', stream: 'application', event: 'example.updated', payload: { version: 3 }, private_transport_field: 'discard' }))
 assert.deepEqual(await event, { event: 'example.updated', payload: { version: 3 } })
})
