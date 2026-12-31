import { TransportError, type Request, type Target, type Platform } from './protocol.js'
import { AuthError, capability, type Session } from '../auth/types.js'
import { authRequest, getIdentity, revokeSession } from '../auth/requests.js'
import { nativeSession } from '../auth/validation.js'
import { monitorSocket } from './heartbeat.js'
export interface Credentials {
  session?: Session
  onSession?: (session: Session | null) => void | Promise<void>
}

export function network(
  target: Target,
  auth: Credentials,
  socket: (url: string, token?: string) => WebSocket,
): Pick<Platform, 'request' | 'openSocket' | 'sendSocket' | 'clearSession'> & {
  drain(): Promise<void>
  openSpeech(signal: AbortSignal): Promise<WebSocket>
} {
  let current: WebSocket | undefined
  let session = auth.session
  let refresh: Promise<void> | undefined,
    verified: Promise<void> | undefined,
    clearing: Promise<void> | undefined
  let ended = false
  let signingOut = false
  const base = target.serverUrl + '/api/client'
  const clear = () => {
    ended = true
    clearing ??= Promise.resolve()
      .then(() => auth.onSession?.(null))
      .catch(() => {
        throw new TransportError('storage')
      })
    return clearing
  }
  function check() {
    // 主动注销会让旧同步请求失效；不要让它们反过来触发 auth.expired 并中断注销回执。
    if (signingOut) throw new TransportError('closed')
    if (ended) throw new TransportError('unauthorized')
  }
  async function verify(value: Session | undefined, signal?: AbortSignal) {
    const me = await getIdentity(target, value, signal)
    if (me.userId !== target.userId) throw new AuthError('account_mismatch')
  }
  async function rotate(used: Session) {
    let issued = false
    try {
      const data = await authRequest(target, '/auth/native/refresh', true, {
        refresh_token: used.refresh_token!,
      })
      issued = true
      const fresh = nativeSession(data)
      try {
        await verify(fresh)
        try {
          await auth.onSession?.(fresh)
        } catch {
          throw new TransportError('storage')
        }
        session = fresh
      } catch (err) {
        await revokeSession(target, fresh).catch(() => {})
        throw err
      }
    } catch (err) {
      if (
        issued ||
        (err instanceof AuthError && ['unauthorized', 'bad_response'].includes(err.code))
      )
        await clear()
      throw err
    }
  }
  async function renew(used: Session) {
    check()
    if (used !== session) return
    if (
      !used.refresh_token ||
      [used.refresh_expires_at, used.refresh_absolute_expires_at].some(
        (v) => v && Date.parse(v) <= Date.now(),
      )
    ) {
      await clear()
      throw new TransportError('unauthorized')
    }
    // 轮换是整个账号共享的操作，不绑定某一个 HTTP 或 WS 等待者的取消信号。
    refresh ??= rotate(used).finally(() => {
      refresh = undefined
    })
    await refresh
  }
  async function verifyInitial(used: Session) {
    try {
      await verify(used)
    } catch (error) {
      if (error instanceof AuthError && error.code === 'unauthorized') {
        await renew(used)
        return
      }
      if (error instanceof AuthError && error.code === 'account_mismatch') await clear()
      throw error
    }
  }
  async function ensure(signal: AbortSignal) {
    check()
    if (!session) return verify(undefined, signal)
    if (refresh) await refresh
    else if (
      session.refresh_token &&
      session.expires_at &&
      Date.parse(session.expires_at) <= Date.now() + 300000
    ) {
      await renew(session)
      verified = Promise.resolve()
    }
    check()
    verified ??= verifyInitial(session).catch((e) => {
      verified = undefined
      throw e
    })
    await verified
    check()
  }
  function send(req: Request, signal: AbortSignal) {
    check()
    const headers: Record<string, string> = {
      'X-MagicChat-UI-Version': '1',
      ...(req.form ? {} : { 'Content-Type': 'application/json' }),
    }
    if (session) Object.assign(headers, capability, { Authorization: 'Bearer ' + session.token })
    return fetch(base + req.path, {
      method: req.method,
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(req.form ? 1800000 : 20000)]),
      credentials: session ? 'omit' : 'include',
      cache: 'no-store',
      redirect: 'error',
      body: req.form ?? (req.body == null ? undefined : JSON.stringify(req.body)),
    })
  }
  return {
    async openSpeech(signal) {
      if (!session) throw new TransportError('unsupported_host')
      await ensure(signal)
      check()
      signal.throwIfAborted()
      return socket(base.replace(/^http/, 'ws') + '/asr/realtime', session.token)
    },
    async drain() {
      ended = true
      await refresh?.catch(() => {})
      await clearing
    },
    async clearSession() {
      ended = true
      await refresh?.catch(() => {})
      if (session) await clear()
    },
    async request(req, signal) {
      const logout = req.path === '/auth/logout'
      if (logout && session) {
        signingOut = true
        ended = true
        try {
          await refresh
          await revokeSession(target, session)
          return JSON.stringify({ success: true, data: {} })
        } finally {
          await clear()
        }
      }
      await ensure(signal)
      const used = session
      // 注销验证码错误也是 401，不应触发令牌轮换或重放注销请求。
      async function sendChecked() {
        const response = await send(req, signal)
        if (response.status === 401 && req.path === '/me/deactivation') {
          const error = await response
            .clone()
            .json()
            .catch(() => null)
          if (error?.success === false && error.error?.code === 'invalid_code') {
            await response.body?.cancel()
            throw new TransportError('invalid_code')
          }
        }
        return response
      }
      let response = await sendChecked()
      check()
      if (response.status === 401 && used?.refresh_token) {
        await response.body?.cancel()
        await renew(used)
        response = await sendChecked()
        check()
      }
      if (response.status === 401) {
        if (session) await clear()
        throw new TransportError('unauthorized')
      }
      if (response.status === 429 || response.status >= 500) throw new TransportError('network')
      const result = await response.text()
      // 成功注销会清除 Cookie。只接受该操作的空回执，不返回未经复核的其他账号数据。
      if (
        !session &&
        req.method === 'POST' &&
        req.path === '/me/deactivation' &&
        response.status === 200
      ) {
        const envelope = JSON.parse(result)
        if (envelope?.success === true) {
          check()
          ended = true
          return JSON.stringify({ success: true, data: {} })
        }
      }
      // Cookie 身份可能被应用外的页面切换，返回业务响应前再次检查。
      if (!session && !logout) await verify(undefined, signal)
      check()
      return result
    },
    sendSocket(frame) {
      if (ended || current?.readyState !== 1 || current.bufferedAmount > 65536)
        throw new TransportError('realtime_unavailable')
      current.send(frame)
    },
    openSocket(receive, disconnected) {
      let ws: (WebSocket & { terminate?: () => void }) | undefined
      let heartbeat: ReturnType<typeof monitorSocket> | undefined
      const abort = new AbortController()
      const stop = () => {
        if (abort.signal.aborted) return
        abort.abort()
        heartbeat?.stop()
        if (current === ws) {
          current = undefined
          verified = undefined
        }
        if (ws && ws.readyState !== 3) {
          if (ws.terminate) ws.terminate()
          else ws.close()
        }
      }
      const fail = (error?: unknown) => {
        if (abort.signal.aborted) return
        stop()
        disconnected(error instanceof TransportError ? error.message : undefined)
      }
      void ensure(abort.signal)
        .then(() => {
          if (abort.signal.aborted) return
          ws = socket(base.replace(/^http/, 'ws') + '/v2/ws?ui_version=1', session?.token)
          current = ws
          heartbeat = monitorSocket(ws, fail)
          // 握手前后各校验一次；建立之后连接身份不随 Cookie 变化。
          let accepted = Promise.resolve()
          ws.onopen = () => {
            if (abort.signal.aborted) return
            heartbeat?.received()
            if (!session) {
              accepted = verify(undefined, abort.signal)
              void accepted.catch(fail)
            }
          }
          ws.onmessage = (event) => {
            if (abort.signal.aborted) return
            heartbeat?.received()
            void accepted.then(
              () => {
                if (!abort.signal.aborted) receive(String(event.data))
              },
              () => {},
            )
          }
          ws.onerror = () => fail()
          ws.onclose = () => fail()
        })
        .catch(fail)
      return stop
    },
  }
}
