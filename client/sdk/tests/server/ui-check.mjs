import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { once } from 'node:events'
import { login, desktopHost } from '../../dist/hosts/desktop.js'
import { createClient } from '../../dist/typescript/index.js'

const fixture = JSON.parse(await readFile(process.argv[2], 'utf8'))
assert.equal(new URL(fixture.url).hostname, '127.0.0.1')
const directory = await mkdtemp(join(tmpdir(), 'ui-sdk-acceptance-'))
let client, ws
try {
  const { session, ...target } = await login({
    serverId: 'ui-acceptance',
    serverUrl: fixture.url,
    email: fixture.email,
    password: fixture.password,
  })
  const api = async (path, method = 'GET', body, token = session.token, capable = true) => {
    const response = await fetch(fixture.url + '/api/client' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(capable ? { 'X-MagicChat-UI-Version': '1' } : {}),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, ...(await response.json()) }
  }
  assert.equal(
    (
      await api(
        '/conversations/' + fixture.conversationId + '/messages',
        'GET',
        undefined,
        session.token,
        false,
      )
    ).status,
    426,
  )
  const original = (await api('/conversations/' + fixture.conversationId + '/messages')).data
    .messages[0]
  assert.equal(original.body.type, 'ui')
  const image = original.body.blocks.find((b) => b.type === 'image')
  assert.ok(image.file_id)
  const permitted = await api('/temporary-files/read-urls', 'POST', { file_ids: [image.file_id] })
  assert.equal(permitted.status, 200)
  const content = await fetch(permitted.data.urls[0].url)
  assert.equal(content.status, 200)
  assert.equal(
    Buffer.from(await content.arrayBuffer())
      .subarray(0, 4)
      .toString(),
    'RIFF',
  )
  const { session: peer } = await login({
    serverId: 'ui-peer',
    serverUrl: fixture.url,
    email: fixture.peerEmail,
    password: fixture.password,
  })
  assert.equal(
    (await api('/temporary-files/read-urls', 'POST', { file_ids: [image.file_id] }, peer.token))
      .status,
    404,
  )
  assert.equal(
    (
      await api(
        '/conversations/' + fixture.conversationId + '/messages',
        'GET',
        undefined,
        peer.token,
      )
    ).status,
    403,
  )
  const query = '/conversations/' + fixture.conversationId + '/messages/choices/query'
  const snapshot = await api(query, 'POST', { message_ids: [fixture.messageId] })
  assert.deepEqual(snapshot.data.snapshots[0].choice.my_option_ids, ['today'])
  const submit =
    '/conversations/' +
    fixture.conversationId +
    '/messages/' +
    fixture.messageId +
    '/choice-response'
  assert.equal((await api(submit, 'PUT', { option_ids: ['today'] })).status, 200)
  assert.equal((await api(submit, 'PUT', { option_ids: ['tomorrow'] })).status, 409)
  const after = await api(query, 'POST', { message_ids: [fixture.messageId] })
  assert.equal(after.data.my_choice_version, snapshot.data.my_choice_version)
  console.log(
    'PASS upgrade gate, original UI, WebP bytes, attachment/member isolation, immutable answer and idempotent retry',
  )

  client = await createClient({ ...target, host: desktopHost({ directory, session }) })
  await client.start()
  await client.conversations.list()
  const page = await client.messages.list({ conversationId: fixture.conversationId })
  assert.ok(page)
  assert.equal((await client.messages.get(fixture.messageId)).body.type, 'ui')
  const destination = await client.conversations.create({
    type: 'group',
    name: 'UI static forward acceptance',
    memberIds: [],
    appIds: [],
  })
  const result = await client.messages.forward({
    sourceConversationId: fixture.conversationId,
    clientForwardId: crypto.randomUUID(),
    messageIds: [fixture.messageId],
    targetConversationIds: [destination.id],
    mode: 'separate',
  })
  assert.equal(result.sentCount, 1)
  await client.messages.list({ conversationId: destination.id })
  const forwarded = await client.messages.get(result.results[0].messageIds[0])
  assert.equal(forwarded.body.type, 'forward_bundle')
  assert.equal(forwarded.body.items[0].body.type, 'ui')
  assert.equal(forwarded.body.items[0].sender_type, 'app')
  assert.ok(!JSON.stringify(forwarded.body).includes('"choice"'))
  assert.ok(!JSON.stringify(forwarded).includes('my_option_ids'))
  console.log('PASS production SDK login/sync/cache and static forwarding without private answer')

  const url = fixture.url.replace('http:', 'ws:') + '/api/app/ws'
  ws = new WebSocket(url, {
    headers: { 'X-MagicChat-App-ID': fixture.appId, Authorization: 'Bearer ui-fixture-app-secret' },
  })
  await once(ws, 'open')
  for (const platform of ['iOS', 'Android']) {
    const id = crypto.randomUUID()
    const result = new Promise((resolve, reject) => {
      const listener = (raw) => {
        const e = JSON.parse(raw)
        if (e.reply_to === id) {
          ws.off('message', listener)
          resolve(e)
        }
      }
      ws.on('message', listener)
      setTimeout(() => reject(new Error('application response timeout')), 6000).unref()
    })
    ws.send(
      JSON.stringify({
        v: 1,
        kind: 'request',
        id,
        method: 'message.send',
        payload: {
          target: { type: 'user', user_id: fixture.userId },
          message: {
            type: 'ui',
            blocks: [
              { type: 'text', text: platform + ' 原生提交验收' },
              {
                type: 'choice',
                title: platform + ' 验收选项',
                selection: 'multiple',
                options: [
                  { id: 'a', label: platform + ' 选项 A' },
                  { id: 'b', label: platform + ' 选项 B' },
                ],
              },
            ],
          },
        },
      }),
    )
    const envelope = await result
    assert.ok(!envelope.error, JSON.stringify(envelope.error))
  }
  console.log('PASS application WebSocket sends two native interaction cards')
} finally {
  ws?.close()
  await client?.close()
  await rm(directory, { recursive: true, force: true })
}
