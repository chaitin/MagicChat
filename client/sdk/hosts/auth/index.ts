import {
  AuthError,
  type AppInfo,
  type AuthWindow,
  type Login,
  type NativeAuthorize,
  type Server,
  type Session,
  type SignedIn,
} from './types.js'
import {
  serverTarget,
  parseInfo,
  emailAddress,
  seconds,
  nativeSession,
  userID,
  token,
} from './validation.js'
import { authRequest, revokeSession, getIdentity, deadline } from './requests.js'
export * from './types.js'
export { getIdentity, revokeSession } from './requests.js'
export { nativeSession, serverTarget, userID } from './validation.js'

export function authService(input: Server, native: boolean) {
  const server = serverTarget(input)
  const next = new Map<string, number>(),
    pending = new Set<string>()
  let known: AppInfo | undefined
  const getInfo = async (signal?: AbortSignal) => {
    const info = parseInfo(await authRequest(server, '/info', native, undefined, undefined, signal))
    known = { ...info }
    return info
  }
  async function requestEmailCode(address: string, signal?: AbortSignal) {
    for (const [key, until] of next) if (until <= Date.now()) next.delete(key)
    if (known && !known.emailCodeLoginEnabled) throw new AuthError('method_disabled')
    const email = emailAddress(address),
      key = email.toLowerCase(),
      left = Math.ceil(((next.get(key) ?? 0) - Date.now()) / 1000)
    if (left > 0 || pending.has(key)) throw new AuthError('rate_limited', Math.max(left, 1))
    pending.add(key)
    try {
      const data = await authRequest(
        server,
        '/auth/email-code/request',
        native,
        { email },
        undefined,
        signal,
      )
      const result = {
        expiresInSeconds: seconds(data.expires_in_seconds, 1),
        retryAfterSeconds: seconds(data.retry_after_seconds, 0),
      }
      next.set(key, Date.now() + result.retryAfterSeconds * 1000)
      return result
    } catch (e) {
      if (e instanceof AuthError && e.retryAfterSeconds)
        next.set(key, Date.now() + e.retryAfterSeconds * 1000)
      throw e
    } finally {
      pending.delete(key)
    }
  }
  async function passwordOrCode(
    input: { email: string; password: string } | { email: string; code: string },
    signal?: AbortSignal,
  ) {
    const email = emailAddress(input.email)
    if (known && !('password' in input ? known.passwordLoginEnabled : known.emailCodeLoginEnabled))
      throw new AuthError('method_disabled')
    if ('password' in input) {
      if (typeof input.password !== 'string' || !input.password || input.password.length > 4096)
        throw new AuthError('invalid_secret')
      return authRequest(
        server,
        '/auth/login',
        native,
        { email, password: input.password },
        undefined,
        signal,
      )
    }
    if (typeof input.code !== 'string' || !/^[0-9]{8}$/.test(input.code))
      throw new AuthError('invalid_secret')
    return authRequest(
      server,
      '/auth/email-code/login',
      native,
      { email, code: input.code },
      undefined,
      signal,
    )
  }
  async function thirdParty<T extends { callbackUrl: string }>(
    key: string,
    open: (input: AuthWindow) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const info = await getInfo(signal)
    if (!info.thirdPartyProviders.some((item) => item.key === key)) throw new AuthError('invalid_provider')
    const redirect = '/init?desktop-auth=complete'
    const start = new URL(
      server.serverUrl + '/api/client/auth/third-party/' + encodeURIComponent(key) + '/start',
    )
    start.searchParams.set('redirect', redirect)
    const callbackUrl = new URL(redirect, server.serverUrl).href
    if (signal?.aborted) throw new AuthError('cancelled')
    const { signal: abort, dispose } = deadline(300000, signal)
    const cancelError = () => new AuthError(signal?.aborted ? 'cancelled' : 'timeout')
    const request: AuthWindow = {
      startUrl: start.href,
      callbackUrl,
      signal: abort,
    }
    if (native && info.desktopBrowserLogin) {
      const path = '/auth/third-party/' + encodeURIComponent(key) + '/desktop'
      request.desktopBrowser = {
        startUrl: server.serverUrl + '/api/client' + path + '/start',
        async redeem(code, verifier) {
          if (abort.aborted) throw cancelError()
          const data = await authRequest(
            server,
            path + '/redeem',
            true,
            {
              code,
              code_verifier: verifier,
            },
            undefined,
            abort,
          )
          if (data.redirect !== redirect) throw new AuthError('invalid_callback')
          return { callbackUrl, token: token(data.token) }
        },
      }
    }
    const result = await new Promise<T>((resolve, reject) => {
      const cancel = () => reject(cancelError())
      abort.addEventListener('abort', cancel, { once: true })
      void Promise.resolve()
        .then(() => open(request))
        .then(resolve, reject)
        .finally(() => abort.removeEventListener('abort', cancel))
    }).finally(dispose)
    if (abort.aborted) throw cancelError()
    if (result?.callbackUrl !== callbackUrl) throw new AuthError('invalid_callback')
    return result
  }
  return { server, getInfo, requestEmailCode, passwordOrCode, thirdParty }
}

export function createNativeAuth(input: Server) {
  const { server, getInfo, requestEmailCode, passwordOrCode, thirdParty } = authService(input, true)
  async function accept(raw: unknown, expected?: unknown, signal?: AbortSignal): Promise<SignedIn> {
    let session: SignedIn['session']
    try {
      session = nativeSession(raw)
    } catch (error) {
      if (error instanceof AuthError) error.loginStage = raw == null ? 'missing_session' : 'session'
      throw error
    }
    try {
      let expectedId: string | undefined
      if (expected !== undefined) {
        try {
          expectedId = userID(expected)
        } catch (error) {
          if (error instanceof AuthError) error.responseIssue = 'login_id'
          throw error
        }
      }
      const identity = await getIdentity(server, session, signal)
      if (expectedId !== undefined && expectedId !== identity.userId)
        throw new AuthError('account_mismatch')
      return { ...identity, session }
    } catch (e) {
      if (e instanceof AuthError) e.loginStage = 'identity'
      await revokeSession(server, session).catch(() => {})
      throw e
    }
  }
  async function signIn(
    input: { email: string; password: string } | { email: string; code: string },
    signal?: AbortSignal,
  ) {
    const data = await passwordOrCode(input, signal).catch((error) => {
      if (error instanceof AuthError) error.loginStage = 'request'
      throw error
    })
    return accept(data.mobile_session, data.user?.id ?? null, signal)
  }
  async function loginWithThirdParty(provider: string, open: NativeAuthorize, signal?: AbortSignal) {
    const result = await thirdParty(provider, open, signal)
    const temporary = token(result.token)
    let raw
    try {
      raw = await authRequest(server, '/auth/native/exchange', true, {}, temporary, signal)
    } catch (e) {
      await revokeSession(server, { token: temporary }).catch(() => {})
      throw e
    }
    return accept(raw, undefined, signal)
  }
  return {
    getInfo,
    requestEmailCode,
    login: signIn,
    loginWithThirdParty,
    revoke: (session: Session) => revokeSession(server, session),
  }
}
export async function login(input: Login, signal?: AbortSignal) {
  const { serverId, serverUrl, userId, session } = await createNativeAuth(input).login(input, signal)
  return { serverId, serverUrl, userId, session }
}
