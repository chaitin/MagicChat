import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { createClient } from '../dist/typescript/index.js'
import { desktopHost } from '../dist/hosts/desktop.js'
export const uid = () => crypto.randomUUID()
export async function fixture(t, handler) {
  const userId = uid(),
    requests = [],
    directory = mkdtempSync(join(tmpdir(), 'im-client-'))
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      path = url.pathname.slice('/api/client'.length)
    let raw = ''
    for await (const c of req) raw += c
    const body = raw ? JSON.parse(raw) : undefined
    try {
      const request = { path, method: req.method, params: url.searchParams, body, userId }
      if (path !== '/me') requests.push(request)
      const data = path === '/me' ? { user: { id: userId } } : await handler(request)
      if (data?.rawHTTPResponse) {
        res.end(JSON.stringify(data.rawHTTPResponse))
        return
      }
      if (data?.statusCode) {
        res.writeHead(data.statusCode)
        res.end(JSON.stringify({ success: false, error: { code: data.code } }))
        return
      }
      res.end(JSON.stringify({ success: true, data: data ?? { conversations: [], has_more: false } }))
    } catch (err) {
      res.writeHead(500)
      res.end(String(err))
    }
  })
  const wss = new WebSocketServer({ server, path: '/api/client/v2/ws' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const clients = []
  const start = async (online = true) => {
    const client = await createClient({
      serverId: 'local',
      serverUrl: 'http://127.0.0.1:' + server.address().port,
      userId,
      online,
      host: desktopHost({ directory, session: { token: 'test-only' } }),
    })
    clients.push(client)
    await client.start()
    return client
  }
  t.after(async () => {
    for (const c of clients) await c.close()
    for (const ws of wss.clients) ws.terminate()
    wss.close()
    server.closeAllConnections()
    server.close()
    rmSync(directory, { recursive: true })
  })
  return { userId, requests, start, wss, directory }
}

export const group = (fields = {}) => ({
  id: uid(),
  type: 'group',
  last_message_seq: 10,
  last_event_seq: 0,
  last_read_seq: 1,
  history_visible_from_seq: 1,
  pinned: false,
  muted: false,
  hidden: false,
  ...fields,
})

export const message = (cid, seq) => ({
  id: uid(),
  conversation_id: cid,
  seq,
  sender: { id: uid(), type: 'user' },
  body: { type: 'text', content: '测试记录' + seq },
  created_at: '2026-12-15T10:00:00Z',
})

export function waitFor(c, name, ok = () => true) {
  const d = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (e.name === name && ok(e.data)) {
      stop()
      d.resolve(e.data)
    }
  })
  return d.promise
}
