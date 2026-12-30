import { createIntegrations } from '../dist/typescript/integrations.js'
import { desktopIntegrationHost } from '../dist/hosts/integration-desktop.js'
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export async function fixture(t, handle = () => {}) {
  const calls = []
  const client = await createIntegrations({
    serverId: 'test',
    serverUrl: 'https://chat.test',
    userId,
    host: desktopIntegrationHost(async (op, signal) => {
      calls.push(op)
      const override = await handle(op, signal)
      if (override !== undefined) return override
      if (op.action === 'pkce') return { verifier: 'v'.repeat(64), challenge: 'c'.repeat(43) }
      if (op.action === 'chat') {
        if (op.path === '/info') return { documents_enabled: true }
        if (op.path === '/rtc/launch')
          return {
            enabled: true,
            url: 'https://meet.test',
            identity_origin: 'https://issuer.test',
          }
        if (op.path === '/documents/workspace')
          return {
            url: 'https://docs.test/studio/',
            origins: ['https://docs.test'],
            identity_origin: 'https://issuer.test',
            integrations: ['magicdoc'],
          }
        if (op.path === '/auth/oidc-bootstrap')
          return {
            code: 'one-use',
            consume_url: 'https://issuer.test/oidc/native-session',
          }
      }
      if (op.url?.endsWith('/api/v1/preferences'))
        return { receive_calls: 'members', do_not_disturb: false }
      if (op.url?.endsWith('/native/login'))
        return {
          transaction: 'transaction',
          authorize_url: 'https://issuer.test/oidc/authorize?state=state',
        }
      if (op.url?.endsWith('/oidc/native-code'))
        return { code: 'authorization-code', state: 'state' }
      if (op.url?.endsWith('/native/session'))
        return {
          token: 'meeting-only-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          principal: { user_id: userId },
        }
      return { ok: true }
    }),
  })
  t.after(() => client.close())
  return { client, calls }
}
