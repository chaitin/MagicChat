import { TransportError, type Target } from '../common/protocol.js'
export type Server = Pick<Target, 'serverId' | 'serverUrl'>
export type Session = {
  token: string
  refresh_token?: string
  expires_at?: string
  refresh_expires_at?: string
  refresh_absolute_expires_at?: string
}
export type NativeSession = Required<Session>
export type Login = Server & { email: string; password: string }
export type AuthUser = {
  id: string
  name: string
  email: string
  avatar: string
  nickname: string
  phone: string
}
export type Provider = { key: string; name: string }
export type AppInfo = {
  authenticated?: boolean
  appName: string
  organizationName: string
  passwordLoginEnabled: boolean
  emailCodeLoginEnabled: boolean
  thirdPartyProviders: Provider[]
}
export type SignedIn = Target & { user: AuthUser; session: NativeSession }
export type WebIdentity = Target & { user: AuthUser }
export type AuthWindow = { startUrl: string; callbackUrl: string; signal: AbortSignal }
export type NativeAuthorize = (request: AuthWindow) => Promise<{ callbackUrl: string; token: string }>
export type WebAuthorize = (request: AuthWindow) => Promise<{ callbackUrl: string }>
export class AuthError extends TransportError {
  constructor(
    public readonly code: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(code)
  }
}
export const capability = { 'X-MagicChat-Native-Session': '2' }
