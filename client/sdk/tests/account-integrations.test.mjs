import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'

test('account-owned integrations preserve raw identity bootstrap responses on the authenticated transport', async (t) => {
  const { start, requests } = await fixture(t, ({path}) => {
    if (path === '/auth/oidc-bootstrap') return { rawHTTPResponse: {
      code: 'one-use', consume_url: 'https://issuer.test/oidc/native-session', expires_at: '2027-01-01T00:00:00Z',
    } }
  })
  const client = await start()
  const result = await client.identity.bootstrap({
    authorizeUrl: 'https://issuer.test/oidc/authorize?state=state', transaction: 'view', issuer: 'https://issuer.test',
  })
  assert.equal(result.code, 'one-use')
  assert.equal(result.consume_url, 'https://issuer.test/oidc/native-session')
  assert.equal(requests.filter((r) => r.path === '/auth/oidc-bootstrap').length, 1)
})
