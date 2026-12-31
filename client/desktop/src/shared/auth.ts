export const OFFICIAL_SERVER_URL = "https://app.jiying.chat"
export const OFFICIAL_SERVER_ID = "official"
export const AUTH_CHANNELS = {
  getInfo: "desktop-next:v1:auth-info",
  getServer: "desktop-next:v1:auth-server",
  getServers: "desktop-next:v1:auth-servers",
  restoreLastSession: "desktop-next:v1:auth-restore-last-session",
  saveServer: "desktop-next:v1:auth-save-server",
  deleteServer: "desktop-next:v1:auth-delete-server",
  checkServer: "desktop-next:v1:auth-check-server",
  checkServers: "desktop-next:v1:auth-check-servers",
  connect: "desktop-next:v1:auth-connect",
  signIn: "desktop-next:v1:auth-sign-in",
  signInThirdParty: "desktop-next:v1:auth-sign-in-third-party",
  sendCode: "desktop-next:v1:auth-send-code",
  signOut: "desktop-next:v1:auth-sign-out",
} as const

export type LoginMethod = "email-code" | "password"
export type ServerPreference = { url: string }
export type ServerProfile = ServerPreference & {
  id: string
  name: string
  builtin: boolean
}
export type ServerCatalog = { activeServerId: string; servers: ServerProfile[] }
export type SaveServerInput = {
  id?: string
  name: string
  url: string
}
export type ServerCheck = {
  serverId: string
  status: "available" | "unavailable"
  checkedAt: number
  organizationName?: string
  message?: string
}
export type AuthUser = {
  id: string
  email: string
  name: string
  avatar: string
  nickname?: string
  phone?: string
}
export type ThirdPartyProvider = { key: string; name: string }
export type AppInfo = {
  documentsEnabled?: boolean
  appName: string
  organizationName: string
  emailCodeLoginEnabled: boolean
  passwordLoginEnabled: boolean
  thirdPartyProviders: ThirdPartyProvider[]
}
export type SavedLogin = {
  method: LoginMethod
  email: string
  password?: string
}
export type Connection = {
  targetId: string
  server: ServerProfile
  info: AppInfo
  user: AuthUser | null
  savedLogin?: SavedLogin
}
export type RestoredSession = {
  catalog: ServerCatalog
  connection: Connection | null
}
export type AuthProblem = { code: string; message: string; retryAfterSeconds?: number }
export type AuthResult<T> = { ok: true; data: T } | { ok: false; error: AuthProblem }
export type SignInInput = {
  targetId: string
  method: LoginMethod
  email: string
  secret: string
}
export type CodeResult = { expiresInSeconds: number; retryAfterSeconds: number }
export type SignInResult = { user: AuthUser; savedLogin?: SavedLogin; targetId?: string }
export const SDK_ACCOUNT_CHANNELS = {
  cancelThirdParty: "desktop-sdk:v1:accounts-cancel-third-party",
  list: "desktop-sdk:v1:accounts-list",
  switchTo: "desktop-sdk:v1:accounts-switch",
  ended: "desktop-sdk:v1:account-ended",
} as const
export type AccountSummary = { key: string; name: string; serverName: string; current: boolean }
export interface AccountBridge {
  cancelThirdParty(targetId: string): Promise<AuthResult<null>>
  list(): Promise<AuthResult<AccountSummary[]>>
  switchTo(input: { targetId: string | null; key: string }): Promise<AuthResult<Connection>>
  onEnded(callback: (event: { targetId: string; message: string }) => void): () => void
}
export type ThirdPartySignInInput = { targetId: string; providerKey: string }

export interface AuthBridge {
  readonly accounts?: AccountBridge
  getServer(): Promise<AuthResult<ServerProfile>>
  getServers(): Promise<AuthResult<ServerCatalog>>
  restoreLastSession(): Promise<AuthResult<RestoredSession>>
  saveServer(
    input: SaveServerInput,
  ): Promise<AuthResult<{ catalog: ServerCatalog; check: ServerCheck }>>
  deleteServer(id: string): Promise<AuthResult<ServerCatalog>>
  checkServer(id: string): Promise<AuthResult<ServerCheck>>
  checkServers(): Promise<AuthResult<ServerCheck[]>>
  getInfo(targetId: string): Promise<AuthResult<AppInfo>>
  connect(serverId: string): Promise<AuthResult<Connection>>
  signIn(input: SignInInput): Promise<AuthResult<SignInResult>>
  signInThirdParty(input: ThirdPartySignInInput): Promise<AuthResult<SignInResult>>
  sendCode(input: { targetId: string; email: string }): Promise<AuthResult<CodeResult>>
  signOut(targetId: string): Promise<AuthResult<null>>
}

export class AuthFailure extends Error {
  readonly code: string
  readonly retryAfterSeconds?: number

  constructor(code: string, message: string, retryAfterSeconds?: number) {
    super(message)
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export function isAuthenticationFailure(code: string): boolean {
  return [
    "unauthorized",
    "not_authenticated",
    "invalid_session",
    "expired_session",
    "stale_target",
    "secure_storage_unavailable",
    "http_401",
  ].includes(code)
}

export function normalizeServerName(value: unknown): string {
  if (typeof value !== "string") throw new AuthFailure("invalid_server_name", "请输入服务器名称")
  const name = value.trim()
  if (!name || name.length > 64)
    throw new AuthFailure("invalid_server_name", "服务器名称应为 1 至 64 个字符")
  return name
}

export function normalizeServer(input: ServerPreference): ServerPreference {
  if (!input || typeof input.url !== "string" || input.url.length > 2048) {
    throw new AuthFailure("invalid_server", "请输入有效的服务器地址")
  }
  const value = input.url.trim()
  if (!value) throw new AuthFailure("invalid_server", "请输入服务器地址")
  let url: URL
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`)
  } catch {
    throw new AuthFailure("invalid_server", "服务器地址格式不正确")
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new AuthFailure("invalid_server", "服务器地址格式不正确")
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/"
  return { url: url.toString().replace(/\/$/, "") }
}

export function resolveLoginMethod(info: AppInfo, preferred: LoginMethod): LoginMethod | null {
  if (info.emailCodeLoginEnabled && info.passwordLoginEnabled) return preferred
  if (info.emailCodeLoginEnabled) return "email-code"
  return info.passwordLoginEnabled ? "password" : null
}

export function normalizeEmail(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
  ) {
    throw new AuthFailure("invalid_email", "请输入有效的邮箱地址")
  }
  return value.trim()
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
