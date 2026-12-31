import { normalizeTarget, type Target } from '../common/protocol.js'
import {
  AuthError,
  type AuthUser,
  type Server,
  type AppInfo,
  type NativeSession,
  type Session,
} from './types.js'

export function serverTarget(server: Server): Server {
  let target: Target
  try {
    target = normalizeTarget({ ...server, userId: '' })
  } catch {
    throw new AuthError('invalid_server')
  }
  return { serverUrl: target.serverUrl, serverId: target.serverId }
}
function string(value: unknown, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new AuthError('bad_response')
  return value.trim()
}
export function token(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 8192 || /[^!-~]/.test(value))
    throw new AuthError('invalid_session')
  return value
}
function date(value: unknown) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
    throw new AuthError('invalid_session')
  return value
}
export function nativeSession(raw: unknown, stored = false): NativeSession {
  const data = raw as Partial<Session> | null
  const session = {
    token: token(data?.token),
    refresh_token: token(data?.refresh_token),
    expires_at: date(data?.expires_at),
    refresh_expires_at: date(data?.refresh_expires_at),
    refresh_absolute_expires_at: date(data?.refresh_absolute_expires_at),
  }
  if (
    !stored &&
    [session.expires_at, session.refresh_expires_at, session.refresh_absolute_expires_at].some(
      (d) => Date.parse(d) <= Date.now(),
    )
  )
    throw new AuthError('expired_session')
  return session
}
export function userID(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
    throw new AuthError('bad_response')
  return value.toLowerCase()
}
export function user(value: any): AuthUser {
  const optional = (s: unknown) => (typeof s === 'string' ? s : '')
  return {
    id: userID(value?.id),
    name: optional(value.name),
    email: optional(value.email),
    avatar: optional(value.avatar),
    nickname: optional(value.nickname),
    phone: optional(value.phone),
  }
}
export function emailAddress(value: string) {
  if (
    typeof value !== 'string' ||
    value.length > 320 ||
    !/^[^\x00-\x20@\x7f\s]+@[^\x00-\x20@\x7f\s]+$/.test(value.trim())
  )
    throw new AuthError('invalid_email')
  return value.trim()
}
export function seconds(n: unknown, min: number) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > 86400)
    throw new AuthError('bad_response')
  return n
}
export function parseInfo(data: any): AppInfo {
  const list = data.third_party_providers ?? data.oidc_providers ?? []
  if (!Array.isArray(list) || list.length > 20) throw new AuthError('bad_response')
  const seen = new Set<string>()
  return {
    appName: string(data.app_name),
    ...(data.desktop_browser_login === true && { desktopBrowserLogin: true }),
    authenticated: data.authenticated === true,
    organizationName: string(data.organization_name),
    passwordLoginEnabled: data.password_login_enabled !== false,
    emailCodeLoginEnabled: data.email_code_login_enabled === true,
    thirdPartyProviders: list.map((item) => {
      const key = string(item?.key, 128)
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(key) || seen.has(key)) throw new AuthError('bad_response')
      seen.add(key)
      return { key, name: string(item.name) }
    }),
  }
}
