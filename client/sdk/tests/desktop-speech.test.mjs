import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { createClient } from '../dist/typescript/index.js'
import { desktopHost } from '../dist/hosts/desktop.js'

test('桌面转写通过当前账号 Worker 独立建连，离线取消且不重放', { timeout: 12000 }, async (t) => {
  const userId = crypto.randomUUID(),
    directory = mkdtempSync(join(tmpdir(), 'speech-'))
  const server = createServer((req, res) => {
    const data =
      req.url === '/api/client/me' ? { user: { id: userId } } : { conversations: [], has_more: false }
    res.end(JSON.stringify({ success: true, data }))
  })
  const ws = new WebSocketServer({ server })
  const audio = []
  let connections = 0
  ws.on('connection', (socket, req) => {
    if (req.url !== '/api/client/asr/realtime') return
    connections++
    if (req.headers.authorization !== 'Bearer test-only') return socket.close()
    socket.send(JSON.stringify({ type: 'ready' }))
    socket.on('message', (data, binary) => {
      if (binary) audio.push([...data])
      else if (JSON.parse(data.toString()).type === 'commit')
        socket.send(JSON.stringify({ type: 'completed', text: '完成' }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let client
  t.after(async () => {
    await client?.close()
    for (const socket of ws.clients) socket.terminate()
    ws.close()
    server.closeAllConnections()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  })
  client = await createClient({
    serverId: 'test',
    serverUrl: 'http://127.0.0.1:' + server.address().port,
    userId,
    online: false,
    host: desktopHost({ directory, session: { token: 'test-only' } }),
  })
  await client.start()
  assert.equal(client.speech.available, true)
  await assert.rejects(client.speech.create({}).connect())
  await client.setOnline(true)
  const result = Promise.withResolvers()
  const stream = client.speech.create({ onCompleted: result.resolve, onError: result.reject })
  await stream.connect()
  stream.sendAudio(new Uint8Array([2, 0, 4, 0]).buffer)
  stream.commit()
  assert.equal(await result.promise, '完成')
  assert.deepEqual(audio, [[2, 0, 4, 0]])
  const next = client.speech.create({})
  await next.connect()
  await client.setOnline(false)
  assert.throws(() => next.sendAudio(new ArrayBuffer(2)))
  await client.setOnline(true)
  await assert.rejects(next.connect())
  assert.equal(connections, 2)
})
