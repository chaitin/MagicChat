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
  desktopBrowserLogin?: boolean
  authenticated?: boolean
  appName: string
  organizationName: string
  passwordLoginEnabled: boolean
  emailCodeLoginEnabled: boolean
  thirdPartyProviders: Provider[]
}
export type SignedIn = Target & { user: AuthUser; session: NativeSession }
export type WebIdentity = Target & { user: AuthUser }
export type AuthWindow = {
  startUrl: string
  callbackUrl: string
  signal: AbortSignal
  /** 仅支持系统浏览器授权的服务端提供。宿主验证本机回调后用一次性码和 PKCE 校验值完成授权。 */
  desktopBrowser?: {
    startUrl: string
    redeem(code: string, verifier: string): Promise<{ callbackUrl: string; token: string }>
  }
}
export type NativeAuthorize = (request: AuthWindow) => Promise<{ callbackUrl: string; token: string }>
export type WebAuthorize = (request: AuthWindow) => Promise<{ callbackUrl: string }>
export class AuthError extends TransportError {
  /** 仅标识原生登录失败的步骤，不附带请求参数、响应或凭据。 */
  loginStage?: 'request' | 'missing_session' | 'session' | 'identity'
  /** 仅固定的校验分支，不记录响应正文或用户标识。 */
  responseIssue?: 'json' | 'data' | 'size' | 'login_id' | 'me_id'

  constructor(
    public readonly code: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(code)
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}
export const capability = { 'X-MagicChat-Native-Session': '2' }
