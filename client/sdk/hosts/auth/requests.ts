import { AuthError, capability, type Server, type Session } from './types.js'
import { token, user } from './validation.js'

// 认证响应只接受小型 JSON，不传播服务器原始响应、凭据或请求内容。
export async function authRequest(
  server: Server,
  path: string,
  native: boolean,
  body?: Record<string, string>,
  bearer?: string,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(20000)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (native) Object.assign(headers, capability)
  if (bearer) headers.Authorization = 'Bearer ' + token(bearer)
  if (body) headers['Content-Type'] = 'application/json'
  try {
    const response = await fetch(server.serverUrl + '/api/client' + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: native ? 'omit' : 'include',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status === 429 || response.status === 401 || response.status >= 500)
      await response.body?.cancel().catch(() => {})
    if (response.status === 429) {
      const retry = Number(response.headers.get('retry-after'))
      throw new AuthError(
        'rate_limited',
        Number.isSafeInteger(retry) && retry > 0 && retry <= 86400 ? retry : undefined,
      )
    }
    if (response.status === 401) throw new AuthError('unauthorized')
    if (response.status >= 500) throw new AuthError('network')
    const reader = response.body?.getReader()
    if (!reader) throw new AuthError('bad_response')
    let size = 0,
      raw = ''
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 131072) throw new AuthError('bad_response')
        raw += decoder.decode(value, { stream: true })
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    const envelope = JSON.parse(raw + decoder.decode())
    if (!response.ok || envelope?.success !== true) {
      const code = envelope?.error?.code
      throw new AuthError(typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'auth_failed')
    }
    if (!envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data))
      throw new AuthError('bad_response')
    return envelope.data
  } catch (e) {
    if (e instanceof AuthError) throw e
    throw new AuthError(
      signal?.aborted
        ? 'cancelled'
        : timeout.aborted
          ? 'timeout'
          : e instanceof SyntaxError
            ? 'bad_response'
            : 'network',
    )
  }
}
export async function revokeSession(server: Server, session: Session) {
  try {
    if (session.refresh_token)
      await authRequest(server, '/auth/native/revoke', true, {
        refresh_token: token(session.refresh_token),
      })
    else await authRequest(server, '/auth/logout', true, {}, session.token)
  } catch (e) {
    if (!(e instanceof AuthError && e.code === 'unauthorized')) throw e
  }
}
export async function getIdentity(server: Server, session?: Session, signal?: AbortSignal) {
  const data = await authRequest(server, '/me', !!session, undefined, session?.token, signal)
  const me = user(data.user)
  return { ...server, userId: me.id, user: me }
}
