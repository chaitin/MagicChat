import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createClient } from '../dist/typescript/index.js'
import { runEngine } from '../dist/hosts/runtime.js'
import { group, message, uid, waitFor } from './fixture.mjs'

// 使用实际内核和 SQLite；文件宿主、网络和故障注入均在内存中。
async function setup(t, { stage, failSave, post, online = true, rejectFile = false } = {}) {
  const userId = uid(),
    chat = group({ last_read_seq: 0, last_message_seq: 0 }),
    cid = chat.id
  const raw = new DatabaseSync(':memory:')
  const db = {
    exec: (s) => raw.exec(s),
    rows: (s, p) => {
      if (s.includes('UPDATE OR IGNORE messages SET id=') && failSave?.()) throw Error('模拟事务回滚')
      return raw.prepare(s).all(...p)
    },
    close: () => raw.close(),
  }
  const uploads = [],
    fileOps = [],
    posts = []
  let socket
  const files = {
    stage: stage ?? (async () => 2),
    staged: async () => new Blob(['ab']),
    commit: async (id, key) => {
      fileOps.push(['commit', key])
      return { sizeBytes: 2, localUri: 'memory:' + id }
    },
    discard: async (key) => fileOps.push(['discard', key]),
  }
  const client = await createClient({
    userId,
    online,
    serverId: 'local',
    serverUrl: 'http://127.0.0.1',
    host: async (_, receive) => {
      const engine = await runEngine(
        readFileSync('dist/core.wasm'),
        {
          db,
          files,
          openSocket(cb) {
            socket = cb
            return () => {}
          },
          request: async (r) => {
            let data
            if (r.path.startsWith('/v2/sync/state')) data = { conversations: [chat] }
            else if (r.path === '/v2/sync/messages')
              data = {
                conversations: [
                  {
                    id: cid,
                    messages: uploads,
                    page: {
                      through_seq: chat.last_message_seq,
                      next_seq: chat.last_message_seq,
                      has_more_before: false,
                    },
                  },
                ],
              }
            else {
              const key = r.form?.get('client_message_id') ?? r.body.client_message_id
              posts.push(key)
              if (r.form && rejectFile)
                return JSON.stringify({
                  success: false,
                  error: { code: 'invalid_request' },
                })
              const m = {
                ...message(cid, posts.length),
                client_message_id: key,
                sender: { type: 'user', id: userId },
              }
              if (r.form) {
                m.body = { type: 'file', file_id: uid(), size_bytes: 2 }
                uploads.push(m)
                chat.last_message_seq = m.seq
              }
              data = post ? await post(m) : { message: m }
            }
            return JSON.stringify({ success: true, data })
          },
        },
        receive,
      )
      return { post: engine.input, close: engine.close }
    },
  })
  t.after(() => client.close())
  await client.start()
  const send = (content) => client.messages.send({ conversationId: cid, body: { type: 'text', content } })
  const push = (event) => socket(JSON.stringify({ v: 2, kind: 'event', ...event }))
  return { client, cid, posts, fileOps, send, push, uploads }
}

for (const path of ['补拉确认', '实时先确认', '撤回后确认']) {
  test(path + '：附件只处理一次，后到 HTTP 不重复转正或发布', { timeout: 5000 }, async (t) => {
    const hold = Promise.withResolvers(),
      arrived = Promise.withResolvers()
    const { client, cid, fileOps, push, posts, send } = await setup(t, {
      post: async (m) => {
        if (m.seq > 1) return { message: m }
        arrived.resolve(m)
        if (path === '实时先确认') {
          await hold.promise
          return { message: m }
        }
        if (path === '撤回后确认') m.revoked_at = '2026-12-16T00:00:00Z'
        return { message: { ...m, id: '无效' } }
      },
    })
    await client.conversations.list()
    const sent = []
    client.subscribe((e) => {
      if (e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent')
        sent.push(e.data.localId)
    })
    const ack = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'sent')
    const first = await client.messages.sendFile({ conversationId: cid, source: '资料.txt' })
    const msg = await arrived.promise
    if (path === '实时先确认')
      push({
        stream: 'message',
        event: 'message.created',
        seq: 1,
        conversation_id: cid,
        payload: { message: msg },
      })
    assert.equal((await ack).localId, first.localId)
    const expected = [[path === '撤回后确认' ? 'discard' : 'commit', first.client_message_id]]
    assert.deepEqual(fileOps, expected)
    hold.resolve()
    const nextAck = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'sent')
    const second = await send('后续')
    await nextAck
    assert.deepEqual(fileOps, expected)
    assert.deepEqual(posts, [first.client_message_id, second.client_message_id])
    assert.deepEqual(sent, [first.localId, second.localId])
  })
}

for (const late of ['成功', '失败']) {
  test('图片实时确认即放行后续文字，不等待迟到的 HTTP ' + late, { timeout: 5000 }, async (t) => {
    const hold = Promise.withResolvers(), arrived = Promise.withResolvers()
    const { client, cid, posts, fileOps, send, push } = await setup(t, {
      post: async (m) => {
        if (m.seq === 1) {
          m.body = { type: 'image', file_id: uid(), width: 1, height: 1 }
          arrived.resolve(m)
          await hold.promise
          if (late === '失败') throw Error('模拟迟到的网络错误')
        }
        return { message: m }
      },
    })
    await client.conversations.list()
    const states = []
    client.subscribe((e) => {
      if (e.name === 'message.send_status_changed' && e.data.sendStatus !== 'pending')
        states.push([e.data.localId, e.data.sendStatus])
    })
    const a = await client.messages.sendImage({ conversationId: cid, source: '图.png' })
    const image = await arrived.promise
    const b = await send('后发文字')
    const done = waitFor(
      client,
      'message.send_status_changed',
      (m) => m.localId === b.localId && m.status === 'sent',
    )
    assert.deepEqual(posts, [a.clientMessageId])
    try {
      push({
        stream: 'message', event: 'message.created', seq: 1,
        conversation_id: cid, payload: { message: image },
      })
      await done
      assert.deepEqual(posts, [a.clientMessageId, b.clientMessageId])
    } finally {
      hold.resolve()
    }
    await client.messages.pending()
    assert.deepEqual(states.filter(([id]) => id === a.localId), [[a.localId, 'sent']])
    assert.deepEqual(fileOps, [['discard', a.clientMessageId]])
    assert.deepEqual(await client.messages.pending(), [])
  })
}

test('删除失败附件只丢弃对应的暂存文件，不发出新请求', { timeout: 5000 }, async (t) => {
  const { client, cid, posts, fileOps } = await setup(t, {
    rejectFile: true,
  })
  const failed = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'failed')
  const { localId, clientMessageId } = await client.messages.sendFile({
    conversationId: cid,
    source: '资料.txt',
  })
  await failed
  await client.messages.deleteFailed({
    conversationId: cid,
    localId,
    clientMessageId,
  })
  assert.deepEqual(fileOps, [['discard', clientMessageId]])
  assert.deepEqual(posts, [clientMessageId])
  assert.deepEqual(await client.messages.pending(), [])
})

test('队首退避期间收到实时确认后立即继续同会话，既不重发也不越序', { timeout: 5000 }, async (t) => {
  let first
  const { client, cid, posts, send, push } = await setup(t, {
    post: (m) => {
      if (m.seq === 1) {
        first = m
        return { message: { ...m, id: '无效' } }
      }
      return { message: m }
    },
  })
  await client.conversations.list()
  const retrying = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'retrying')
  const a = await send('第一条')
  await retrying
  const b = await send('第二条')
  const sent = waitFor(
    client,
    'message.send_status_changed',
    (d) => d.sendStatus === 'sent' && d.localId === b.localId,
  )
  assert.deepEqual(posts, [a.clientMessageId])
  // 在首次退避结束前，实时回执应主动唤醒队首。
  const begin = performance.now()
  push({
    stream: 'message',
    event: 'message.created',
    seq: 1,
    conversation_id: cid,
    payload: { message: first },
  })
  await sent
  assert.ok(performance.now() - begin < 850)
  assert.deepEqual(posts, [a.clientMessageId, b.clientMessageId])
})

test('持续存储故障有限退避后上报，不反复发送，恢复后沿用原键', { timeout: 6000 }, async (t) => {
  let broken = true,
    tries = 0
  const { client, posts, send } = await setup(t, {
    failSave: () => {
      tries++
      return broken
    },
  })
  const stopped = waitFor(client, 'outbox.failed', (d) => d.code === 'storage')
  const first = await send('故障前')
  await stopped
  assert.equal(tries, 4)
  assert.deepEqual(posts, [first.client_message_id])
  assert.equal((await client.messages.pending())[0].localId, first.localId)
  broken = false
  const sent = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'sent')
  await client.reconnect()
  assert.equal((await sent).localId, first.localId)
  assert.deepEqual(posts, [first.client_message_id, first.client_message_id])
})

test('本地确认写入短暂失败时只重试本地事务，原会话后续消息继续', { timeout: 5000 }, async (t) => {
  let attempts = 0
  const { client, posts, send } = await setup(t, { online: false, failSave: () => attempts++ === 0 })
  const first = await send('一'),
    second = await send('二')
  const done = waitFor(
    client,
    'message.send_status_changed',
    (d) => d.localId === second.localId && d.sendStatus === 'sent',
  )
  await client.setOnline(true)
  await done
  assert.deepEqual(posts, [first.client_message_id, second.client_message_id])
  assert.deepEqual(await client.messages.pending(), [])
})

test('暂存与同会话后续受理跨过撤权，即使重新加入也不发送旧任务', { timeout: 5000 }, async (t) => {
  const began = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { client, cid, posts, fileOps, push, send } = await setup(t, {
    stage: async () => {
      began.resolve()
      await release.promise
      return 2
    },
  })
  await client.conversations.list()
  const file = client.messages.sendFile({ conversationId: cid, source: '暂存.txt' })
  await began.promise
  const queued = send('旧消息')
  const settled = Promise.allSettled([file, queued])
  const lost = waitFor(client, 'profiles.invalidated', (d) => d.id === cid)
  push({
    stream: 'personal_state',
    event: 'conversation.removed',
    payload: { conversation_id: cid, access_revoked: true },
  })
  await lost
  await client.conversations.get(cid, { refresh: true })
  release.resolve()
  assert.deepEqual(
    (await settled).map((item) => item.reason?.code),
    ['conversation_unavailable', 'conversation_unavailable'],
  )
  assert.deepEqual(await client.messages.pending(), [])
  assert.equal(posts.length, 0)
  assert.deepEqual(
    fileOps.map((x) => x[0]),
    ['discard'],
  )
  const sent = waitFor(client, 'message.send_status_changed', (d) => d.sendStatus === 'sent')
  const accepted = await send('新消息')
  assert.equal((await sent).localId, accepted.localId)
})
