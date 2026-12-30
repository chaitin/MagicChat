import test from 'node:test'
import assert from 'node:assert/strict'
import { applicationRequest, applicationResult } from '../dist/hosts/application.js'
import { openChannel } from '../dist/typescript/common/channel.js'

test('application transport maps owned routes and strips unrelated request capabilities', () => {
  assert.deepEqual(
    applicationRequest({
      method: 'GET',
      path: '/documents/workspace',
      headers: { authorization: 'never-forward' },
      url: 'https://other.invalid',
    }),
    { method: 'GET', path: '/documents/workspace' },
  )
  for (const [method, path] of [
    ['POST', '/auth/logout'],
    ['GET', '/me'],
    ['POST', '/conversations/x/messages'],
    ['POST', '/push/grants/../revoke'],
    ['GET', 'https://other.invalid/info'],
    ['GET', '/info?x=1'],
    ['POST', '/info'],
  ]) {
    assert.throws(() => applicationRequest({ method, path, body: {} }), {
      code: 'request_not_allowed',
    })
  }
  assert.deepEqual(
    applicationRequest({
      method: 'POST',
      path: '/auth/oidc-bootstrap',
      body: { transaction: 'view' },
    }),
    { method: 'POST', path: '/auth/oidc-bootstrap', body: { transaction: 'view' } },
  )
})
test('application responses preserve raw bootstrap payloads and validate envelopes and safe integers', () => {
  assert.deepEqual(applicationResult('{"code":"single-use"}', true), { code: 'single-use' })
  assert.deepEqual(applicationResult('{"success":true,"data":{"enabled":true}}'), { enabled: true })
  assert.throws(() => applicationResult('{"success":false,"error":{"code":"forbidden"}}'), {
    code: 'forbidden',
  })
  assert.throws(() => applicationResult('{"code":"missing-envelope"}'), { code: 'bad_response' })
  assert.throws(
    () => applicationResult('{"success":true,"data":{"version":9007199254740992}}'),
    /unsafe_integer/,
  )
})
test('synchronous host failures reject startup and release the carrier', async () => {
  let closed = 0
  await assert.rejects(
    openChannel(
      async (_target, receive) => {
        receive({ t: 'fatal', error: 'failed' })
        return {
          post() {},
          close() {
            closed++
          },
        }
      },
      { serverId: 's', serverUrl: 'https://example.invalid', userId: 'u' },
    ),
    { code: 'closed' },
  )
  assert.equal(closed, 1)
})

test('staged application workers load without an IM SDK package or database', async (t) => {
  const { mkdtemp, cp, rm, readdir } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const directory = await mkdtemp(join(tmpdir(), '应用集成 isolated '))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await cp(new URL('../dist/', import.meta.url), directory, { recursive: true })
  const { createIntegrations } = await import(
    pathToFileURL(join(directory, 'typescript/integrations.js'))
  )
  const { desktopIntegrationHost } = await import(
    pathToFileURL(join(directory, 'hosts/integration-desktop.js'))
  )
  const client = await createIntegrations({
    serverId: 'staged',
    serverUrl: 'https://example.invalid',
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    host: desktopIntegrationHost(async (op) => {
      assert.equal(op.action, 'chat')
      assert.equal(op.path, '/documents/workspace')
      return {
        url: 'https://docs.example.invalid/studio/',
        origins: ['https://docs.example.invalid'],
        identity_origin: 'https://example.invalid',
        integrations: ['documents'],
      }
    }),
  })
  try {
    const result = await client.documents.open({
      integrationId: 'documents',
      resourceId: 'document',
    })
    assert.equal(result.url, 'https://docs.example.invalid/studio/docs/document')
  } finally {
    await client.close()
  }
  assert.equal(
    (await readdir(directory, { recursive: true })).some((name) =>
      /(?:\.db|\.sqlite|node_modules)$/.test(name),
    ),
    false,
  )
})
