import { createDesktopIntegrations, fetchOIDCBootstrap, fetchDocumentCode } from "./integration-sdk"
import type { IntegrationClient } from "../../../integrations/typescript/integrations"
import { randomUUID } from "node:crypto"
import { BrowserWindow, type Session } from "electron"
import {
  AuthFailure,
  isAuthenticationFailure,
  isRecord,
  normalizeEmail,
  normalizeServer,
  type AuthResult,
  type AuthUser,
  type CodeResult,
  type Connection,
  type ServerCatalog,
  type ServerCheck,
  type ServerProfile,
  type SaveServerInput,
  type RestoredSession,
  type SignInInput,
  type SignInResult,
  type ThirdPartySignInInput,
} from "../shared/auth"
import type {
  AccountDataChangedEvent,
  AccountDataSyncEvent,
  ConversationPresenceEvent,
} from "../shared/account-data"
import {
  type AppSettings,
  type ContentZoom,
  type IncomingMessageNotification,
  type NotificationSettings,
  type ShortcutSettings,
  type ThemePreference,
} from "../shared/desktop"
import { AccountRuntime } from "./account/account-runtime"
import type { MediaDownloadProgress } from "../shared/media"
import { AccountDataFacade } from "./auth/account-data-facade"
import { AppSettingsManager } from "./auth/app-settings-manager"
import {
  accountKey as createAccountKey,
  AppConfigStore,
  createDefaultAppConfig,
  type AppConfig,
  type StoredLogin,
} from "./auth/app-config-store"
import {
  invalidResponse,
  parseAppInfo,
  parseNativeSession,
  parseNativeCredential,
  parseUser,
  request,
  validSeconds,
  type NativeSessionCredential,
} from "./auth/auth-api"
import { clearServerAuthCookies, openThirdPartyLoginWindow } from "./auth/third-party-auth"
import { encryptPassword, readSavedLogin } from "./auth/login-credential"
import { protectNativeSession, restoreNativeSession } from "./auth/native-credential-store"
import { ServerManager } from "./auth/server-manager"

type ActiveConnection = Connection & {
  session: Session
  credential: NativeSessionCredential | null
}
const NATIVE_SESSION_HEADER = "X-MagicChat-Native-Session"
const NATIVE_SESSION_VERSION = "2"

export class AuthController {
  private readonly configStore: AppConfigStore
  private initialization: Promise<void> | null = null
  private config: AppConfig = createDefaultAppConfig()
  private active?: ActiveConnection
  private accountRuntime?: AccountRuntime
  private readonly accountData: AccountDataFacade
  private readonly servers: ServerManager
  private readonly settings: AppSettingsManager
  private integrationRuntime?: { active: ActiveConnection; client: Promise<IntegrationClient> }
  private presenceReader?: (targetId: string, configuration: import("../../../shared/meeting-page").MeetingLaunch, offset: number) => Promise<unknown>
  setMeetingPresenceReader(reader: NonNullable<AuthController["presenceReader"]>) { this.presenceReader = reader }
  private busy = false
  private readonly cooldowns = new Map<string, number>()
  private refreshTask: {
    active: ActiveConnection
    promise: Promise<NativeSessionCredential>
  } | null = null
  private signingOutTarget: ActiveConnection | null = null

  constructor(
    private readonly userDataPath: string,
    private readonly accountEvents: {
      onSyncStateChange: (event: AccountDataSyncEvent) => void
      onDataChanged: (event: AccountDataChangedEvent) => void
      onConversationPresenceChanged: (event: ConversationPresenceEvent) => void
      onIncomingMessage: (event: IncomingMessageNotification) => void
      onMediaProgress: (event: MediaDownloadProgress) => void
      onAccountInvalidated?: () => void | Promise<void>
      isDesktopActive?: () => boolean
    } = {
      onSyncStateChange: () => undefined,
      onDataChanged: () => undefined,
      onConversationPresenceChanged: () => undefined,
      onIncomingMessage: () => undefined,
      onMediaProgress: () => undefined,
    },
  ) {
    this.configStore = new AppConfigStore(userDataPath)
    this.servers = new ServerManager(
      this.configStore,
      () => this.config,
      (config) => {
        this.config = config
      },
      (profile) => {
        if (this.active?.server.id === profile.id) this.active.server = { ...profile }
      },
    )
    this.settings = new AppSettingsManager(
      this.configStore,
      () => this.config,
      (config) => {
        this.config = config
      },
    )
    this.accountData = new AccountDataFacade(
      () => this.initialized,
      (targetId) => void this.requireTarget(targetId),
      () => this.requireAccountRuntime(),
    )
  }

  private get initialized(): Promise<void> {
    this.initialization ??= this.configStore
      .load()
      .then((config) => {
        this.config = config
      })
      .catch((error) => {
        this.initialization = null
        throw error
      })
    return this.initialization
  }

  async getServer(): Promise<ServerProfile> {
    await this.initialized
    return this.servers.activeProfile()
  }

  async getServers(): Promise<ServerCatalog> {
    await this.initialized
    return this.servers.catalog()
  }

  restoreLastSession(): Promise<RestoredSession> {
    return this.exclusive(async () => {
      const accountKey = this.config.lastAccountKey
      const stored = accountKey ? this.config.accountSessions[accountKey] : undefined
      if (!accountKey || !stored) return { catalog: this.servers.catalog(), connection: null }

      const profile = this.config.servers.find((server) => server.id === stored.serverId)
      if (!profile) {
        await this.forgetStoredAccount(accountKey)
        return { catalog: this.servers.catalog(), connection: null }
      }

      const serverSession = this.servers.createSession(profile.url)
      try {
        let credential = restoreNativeSession(stored.encryptedCredential)
        if (Date.parse(credential.expiresAt) <= Date.now() + 5 * 60_000) {
          credential = parseNativeCredential(
            await request(
              serverSession,
              profile.url,
              "/api/client/auth/native/refresh",
              { refresh_token: credential.refreshToken },
              15_000,
              {
                headers: { [NATIVE_SESSION_HEADER]: NATIVE_SESSION_VERSION },
                omitOrigin: true,
              },
            ),
          )
          const encryptedCredential = protectNativeSession(credential)
          if (!encryptedCredential)
            throw new AuthFailure("secure_storage_unavailable", "系统安全存储不可用，请重新登录")
          const accountSessions = {
            ...this.config.accountSessions,
            [accountKey]: { ...stored, encryptedCredential },
          }
          const refreshedConfig = { ...this.config, accountSessions }
          await this.configStore.save(refreshedConfig)
          this.config = refreshedConfig
        }
        const [infoData, accountData] = await Promise.all([
          request(serverSession, profile.url, "/api/client/info", undefined, 3_000, {
            omitOrigin: true,
          }),
          request(serverSession, profile.url, "/api/client/me", undefined, 8_000, {
            headers: { Authorization: `Bearer ${credential.token}` },
            omitOrigin: true,
          }),
        ])
        const info = parseAppInfo(infoData)
        const user = parseUser(accountData)
        if (user.id !== stored.userId) throw new AuthFailure("unauthorized", "登录已失效")
        const connection: Connection = {
          targetId: randomUUID(),
          server: { ...profile },
          info,
          user,
          savedLogin: readSavedLogin(this.config.serverLogins[profile.id]),
        }
        await this.destroyAccountRuntime()
        this.active = {
          ...connection,
          session: serverSession,
          credential,
        }
        await this.createAccountRuntime(this.active)
        const accountSessions = {
          ...this.config.accountSessions,
          [accountKey]: {
            ...this.config.accountSessions[accountKey],
            userEmail: user.email,
            userName: user.name,
            lastUsedAt: Date.now(),
          },
        }
        const config = {
          ...this.config,
          activeServerId: profile.id,
          accountSessions,
          lastAccountKey: accountKey,
        }
        await this.configStore.save(config)
        this.config = config
        return { catalog: this.servers.catalog(), connection }
      } catch (error) {
        if (
          error instanceof AuthFailure &&
          ["unauthorized", "invalid_session", "expired_session"].includes(error.code)
        ) {
          await this.forgetStoredAccount(accountKey)
          return { catalog: this.servers.catalog(), connection: null }
        }
        throw error
      }
    })
  }

  async getAppSettings(): Promise<AppSettings> {
    await this.initialized
    return this.settings.get()
  }

  isActiveTarget(targetId: string) {
    return this.active?.targetId === targetId && Boolean(this.active.user)
  }

  isSigningOut() {
    return Boolean(this.signingOutTarget)
  }

  async initializeAccountData(targetId: string): Promise<null> {
    await this.initialized
    const active = this.requireTarget(targetId)
    const runtime = this.accountRuntime
    if (!active.user || !active.credential || !runtime) {
      throw new AuthFailure("not_authenticated", "请重新登录账号")
    }
    return this.initializeAccountRuntime(active, runtime)
  }

  async leaveRealtime(targetId: string): Promise<null> {
    await this.initialized
    return this.exclusive(async () => {
      const active = this.requireTarget(targetId)
      const state = this.accountRuntime?.getSyncState()
      const invalid =
        state?.state === "failed" && state.error && isAuthenticationFailure(state.error.code)
      if (invalid) {
        const accountKey = active.user ? createAccountKey(active.server.url, active.user.id) : null
        if (accountKey) await this.forgetStoredAccount(accountKey)
        await clearServerAuthCookies(active.session, active.server.url)
      }
      const cleanup = this.destroyAccountRuntime()
      active.user = null
      active.credential = null
      await cleanup
      return null
    })
  }

  async getSyncState(targetId: string) {
    await this.initialized
    this.requireTarget(targetId)
    return this.requireAccountRuntime().getSyncState()
  }

  async retryRealtime(targetId: string): Promise<null> {
    await this.initialized
    this.requireTarget(targetId)
    this.requireAccountRuntime().retryRealtime()
    return null
  }

  async refreshAll(targetId: string): Promise<null> {
    await this.initialized
    const active = this.requireTarget(targetId)
    const runtime = this.accountRuntime
    if (!active.user || !active.credential || !runtime) {
      throw new AuthFailure("not_authenticated", "请重新登录账号")
    }
    // 刷新已登录账号时，普通同步错误不能触发初始化失败的登出清理。
    return this.initializeAccountRuntime(active, runtime, () => runtime.refreshAll(), false)
  }

  async rtc(...args: Parameters<AccountDataFacade["rtc"]>) {
    const input = args[0]
    await this.initialized
    const active = this.requireTarget(input?.targetId)
    if (input.method === "GET" && ["/rtc/launch", "/rtc/presence"].includes(input.path)) {
      const client = await this.integrations(active)
      await client.modules.watch()
      if (input.path === "/rtc/presence") return client.meetings.presence.watch()
      const snapshot = await client.modules.get()
      if (!snapshot.meetings || snapshot.meetingError) throw new AuthFailure("unavailable", "会议配置暂时不可用")
      return snapshot.meetings
    }
    return this.accountData.rtc(...args)
  }

  async getProfile(targetId: string) {
    const user = await this.accountData.getProfile(targetId)
    if (this.active?.targetId === targetId) this.active.user = user
    return user
  }

  async updateProfile(...args: Parameters<AccountDataFacade["updateProfile"]>) {
    const user = await this.accountData.updateProfile(...args)
    if (this.active?.targetId === args[0].targetId) this.active.user = user
    return user
  }

  async uploadProfileAvatar(...args: Parameters<AccountDataFacade["uploadProfileAvatar"]>) {
    const user = await this.accountData.uploadProfileAvatar(...args)
    if (this.active?.targetId === args[0].targetId) this.active.user = user
    return user
  }

  searchLocal(...args: Parameters<AccountDataFacade["searchLocal"]>) {
    return this.accountData.searchLocal(...args)
  }

  listConversations(...args: Parameters<AccountDataFacade["listConversations"]>) {
    return this.accountData.listConversations(...args)
  }

  openTopicConversation(...args: Parameters<AccountDataFacade["openTopicConversation"]>) {
    return this.accountData.openTopicConversation(...args)
  }

  listLocalTopics(...args: Parameters<AccountDataFacade["listLocalTopics"]>) {
    return this.accountData.listLocalTopics(...args)
  }

  listLocalAttachments(...args: Parameters<AccountDataFacade["listLocalAttachments"]>) {
    return this.accountData.listLocalAttachments(...args)
  }

  getLocalMessageContext(...args: Parameters<AccountDataFacade["getLocalMessageContext"]>) {
    return this.accountData.getLocalMessageContext(...args)
  }

  listLocalMessagesAfter(...args: Parameters<AccountDataFacade["listLocalMessagesAfter"]>) {
    return this.accountData.listLocalMessagesAfter(...args)
  }

  refreshGroupProfile(...args: Parameters<AccountDataFacade["refreshGroupProfile"]>) {
    return this.accountData.refreshGroupProfile(...args)
  }

  getConversationInfo(...args: Parameters<AccountDataFacade["getConversationInfo"]>) {
    return this.accountData.getConversationInfo(...args)
  }

  addGroupMembers(...args: Parameters<AccountDataFacade["addGroupMembers"]>) {
    return this.accountData.addGroupMembers(...args)
  }

  manageGroup(...args: Parameters<AccountDataFacade["manageGroup"]>) {
    return this.accountData.manageGroup(...args)
  }

  uploadGroupAvatar(...args: Parameters<AccountDataFacade["uploadGroupAvatar"]>) {
    return this.accountData.uploadGroupAvatar(...args)
  }

  listBindableProjects(...args: Parameters<AccountDataFacade["listBindableProjects"]>) {
    return this.accountData.listBindableProjects(...args)
  }

  listProjects(...args: Parameters<AccountDataFacade["listProjects"]>) {
    return this.accountData.listProjects(...args)
  }

  createProject(...args: Parameters<AccountDataFacade["createProject"]>) {
    return this.accountData.createProject(...args)
  }

  listProjectTasks(...args: Parameters<AccountDataFacade["listProjectTasks"]>) {
    return this.accountData.listProjectTasks(...args)
  }

  getProjectTask(...args: Parameters<AccountDataFacade["getProjectTask"]>) {
    return this.accountData.getProjectTask(...args)
  }

  createProjectTask(...args: Parameters<AccountDataFacade["createProjectTask"]>) {
    return this.accountData.createProjectTask(...args)
  }

  updateProjectTask(...args: Parameters<AccountDataFacade["updateProjectTask"]>) {
    return this.accountData.updateProjectTask(...args)
  }

  deleteProjectTask(...args: Parameters<AccountDataFacade["deleteProjectTask"]>) {
    return this.accountData.deleteProjectTask(...args)
  }

  listProjectMembers(...args: Parameters<AccountDataFacade["listProjectMembers"]>) {
    return this.accountData.listProjectMembers(...args)
  }

  listProjectTaskAssignees(...args: Parameters<AccountDataFacade["listProjectTaskAssignees"]>) {
    return this.accountData.listProjectTaskAssignees(...args)
  }

  listProjectTaskActivities(...args: Parameters<AccountDataFacade["listProjectTaskActivities"]>) {
    return this.accountData.listProjectTaskActivities(...args)
  }

  addProjectTaskComment(...args: Parameters<AccountDataFacade["addProjectTaskComment"]>) {
    return this.accountData.addProjectTaskComment(...args)
  }

  uploadProjectTaskImage(...args: Parameters<AccountDataFacade["uploadProjectTaskImage"]>) {
    return this.accountData.uploadProjectTaskImage(...args)
  }

  readProjectTaskImage(...args: Parameters<AccountDataFacade["readProjectTaskImage"]>) {
    return this.accountData.readProjectTaskImage(...args)
  }

  bindConversationProject(...args: Parameters<AccountDataFacade["bindConversationProject"]>) {
    return this.accountData.bindConversationProject(...args)
  }

  archiveTopic(...args: Parameters<AccountDataFacade["archiveTopic"]>) {
    return this.accountData.archiveTopic(...args)
  }

  markConversationRead(...args: Parameters<AccountDataFacade["markConversationRead"]>) {
    return this.accountData.markConversationRead(...args)
  }

  createGroupConversation(...args: Parameters<AccountDataFacade["createGroupConversation"]>) {
    return this.accountData.createGroupConversation(...args)
  }

  setConversationPinned(...args: Parameters<AccountDataFacade["setConversationPinned"]>) {
    return this.accountData.setConversationPinned(...args)
  }

  setConversationMuted(...args: Parameters<AccountDataFacade["setConversationMuted"]>) {
    return this.accountData.setConversationMuted(...args)
  }

  dismissConversation(...args: Parameters<AccountDataFacade["dismissConversation"]>) {
    return this.accountData.dismissConversation(...args)
  }

  listMessages(...args: Parameters<AccountDataFacade["listMessages"]>) {
    return this.accountData.listMessages(...args)
  }

  loadBeforeMessages(...args: Parameters<AccountDataFacade["loadBeforeMessages"]>) {
    return this.accountData.loadBeforeMessages(...args)
  }

  sendTextMessage(...args: Parameters<AccountDataFacade["sendTextMessage"]>) {
    return this.accountData.sendTextMessage(...args)
  }

  sendRichMessage(...args: Parameters<AccountDataFacade["sendRichMessage"]>) {
    return this.accountData.sendRichMessage(...args)
  }

  sendFileMessage(...args: Parameters<AccountDataFacade["sendFileMessage"]>) {
    return this.accountData.sendFileMessage(...args)
  }

  sendImageMessage(...args: Parameters<AccountDataFacade["sendImageMessage"]>) {
    return this.accountData.sendImageMessage(...args)
  }

  sendVideoMessage(...args: Parameters<AccountDataFacade["sendVideoMessage"]>) {
    return this.accountData.sendVideoMessage(...args)
  }

  retryMessage(...args: Parameters<AccountDataFacade["retryMessage"]>) {
    return this.accountData.retryMessage(...args)
  }

  forwardMessages(...args: Parameters<AccountDataFacade["forwardMessages"]>) {
    return this.accountData.forwardMessages(...args)
  }

  createMessageTopic(...args: Parameters<AccountDataFacade["createMessageTopic"]>) {
    return this.accountData.createMessageTopic(...args)
  }

  revokeMessage(...args: Parameters<AccountDataFacade["revokeMessage"]>) {
    return this.accountData.revokeMessage(...args)
  }

  sendConversationStatus(...args: Parameters<AccountDataFacade["sendConversationStatus"]>) {
    return this.accountData.sendConversationStatus(...args)
  }

  listMessageReactionUsers(...args: Parameters<AccountDataFacade["listMessageReactionUsers"]>) {
    return this.accountData.listMessageReactionUsers(...args)
  }

  setMessageReaction(...args: Parameters<AccountDataFacade["setMessageReaction"]>) {
    return this.accountData.setMessageReaction(...args)
  }

  submitChoiceResponse(...args: Parameters<AccountDataFacade["submitChoiceResponse"]>) {
    return this.accountData.submitChoiceResponse(...args)
  }

  ensureMediaCached(...args: Parameters<AccountDataFacade["ensureMediaCached"]>) {
    return this.accountData.ensureMediaCached(...args)
  }

  checkMediaCached(...args: Parameters<AccountDataFacade["checkMediaCached"]>) {
    return this.accountData.checkMediaCached(...args)
  }

  getOutgoingMedia(...args: Parameters<AccountDataFacade["getOutgoingMedia"]>) {
    return this.accountData.getOutgoingMedia(...args)
  }

  readOutgoingMedia(...args: Parameters<AccountDataFacade["readOutgoingMedia"]>) {
    return this.accountData.readOutgoingMedia(...args)
  }

  getCachedMedia(...args: Parameters<AccountDataFacade["getCachedMedia"]>) {
    return this.accountData.getCachedMedia(...args)
  }

  getCachedMediaResource(...args: Parameters<AccountDataFacade["getCachedMediaResource"]>) {
    return this.accountData.getCachedMediaResource(...args)
  }

  readCachedMedia(...args: Parameters<AccountDataFacade["readCachedMedia"]>) {
    return this.accountData.readCachedMedia(...args)
  }

  fetchTemporaryFile(...args: Parameters<AccountDataFacade["fetchTemporaryFile"]>) {
    return this.accountData.fetchTemporaryFile(...args)
  }

  resolveUserNames(...args: Parameters<AccountDataFacade["resolveUserNames"]>) {
    return this.accountData.resolveUserNames(...args)
  }

  resolveContact(...args: Parameters<AccountDataFacade["resolveContact"]>) {
    return this.accountData.resolveContact(...args)
  }

  getContacts(...args: Parameters<AccountDataFacade["getContacts"]>) {
    return this.accountData.getContacts(...args)
  }

  refreshContacts(...args: Parameters<AccountDataFacade["refreshContacts"]>) {
    return this.accountData.refreshContacts(...args)
  }

  openContactConversation(...args: Parameters<AccountDataFacade["openContactConversation"]>) {
    return this.accountData.openContactConversation(...args)
  }

  createClientApp(...args: Parameters<AccountDataFacade["createClientApp"]>) {
    return this.accountData.createClientApp(...args)
  }

  getClientApp(...args: Parameters<AccountDataFacade["getClientApp"]>) {
    return this.accountData.getClientApp(...args)
  }

  updateClientApp(...args: Parameters<AccountDataFacade["updateClientApp"]>) {
    return this.accountData.updateClientApp(...args)
  }

  deleteClientApp(...args: Parameters<AccountDataFacade["deleteClientApp"]>) {
    return this.accountData.deleteClientApp(...args)
  }

  regenerateClientAppSecret(...args: Parameters<AccountDataFacade["regenerateClientAppSecret"]>) {
    return this.accountData.regenerateClientAppSecret(...args)
  }

  uploadClientAppAvatar(...args: Parameters<AccountDataFacade["uploadClientAppAvatar"]>) {
    return this.accountData.uploadClientAppAvatar(...args)
  }

  getAvatar(...args: Parameters<AccountDataFacade["getAvatar"]>) {
    return this.accountData.getAvatar(...args)
  }

  invalidateAvatar(...args: Parameters<AccountDataFacade["invalidateAvatar"]>) {
    return this.accountData.invalidateAvatar(...args)
  }

  readAvatarResource(...args: Parameters<AccountDataFacade["readAvatarResource"]>) {
    return this.accountData.readAvatarResource(...args)
  }

  getAvatarResourceFilePath(...args: Parameters<AccountDataFacade["getAvatarResourceFilePath"]>) {
    return this.accountData.getAvatarResourceFilePath(...args)
  }

  close() {
    this.destroyAccountRuntime()
  }

  setTheme(theme: ThemePreference): Promise<null> {
    return this.exclusive(() => this.settings.setTheme(theme))
  }

  setContentZoom(zoom: ContentZoom): Promise<null> {
    return this.exclusive(() => this.settings.setContentZoom(zoom))
  }

  setNotificationSettings(settings: NotificationSettings): Promise<null> {
    return this.exclusive(() => this.settings.setNotifications(settings))
  }

  setShortcutSettings(shortcuts: ShortcutSettings): Promise<null> {
    return this.exclusive(() => this.settings.setShortcuts(shortcuts))
  }

  saveServer(input: SaveServerInput): Promise<{ catalog: ServerCatalog; check: ServerCheck }> {
    return this.exclusive(() => this.servers.save(input))
  }

  deleteServer(id: string): Promise<ServerCatalog> {
    return this.exclusive(() => this.servers.delete(id))
  }

  async getInfo(targetId: unknown) {
    await this.initialized
    const active = this.requireTarget(targetId)
    const data = await request(
      active.session,
      active.server.url,
      "/api/client/info",
      undefined,
      3_000,
      { omitOrigin: true },
    )
    if (this.active !== active) throw new AuthFailure("stale_target", "账号已切换")
    return parseAppInfo(data)
  }

  async checkServer(id: string): Promise<ServerCheck> {
    await this.initialized
    return this.servers.inspect(this.servers.getProfile(id))
  }

  async checkServers(): Promise<ServerCheck[]> {
    await this.initialized
    return Promise.all(this.config.servers.map((item) => this.servers.inspect(item)))
  }

  connect(serverId: string): Promise<Connection> {
    return this.exclusive(async () => {
      const profile = this.servers.getProfile(serverId)
      const server = normalizeServer(profile)
      // 即使地址只差端口或部署路径，也使用独立网络会话隔离服务器状态。
      const serverSession = this.servers.createSession(server.url)
      const data = await request(serverSession, server.url, "/api/client/info", undefined, 3_000, {
        omitOrigin: true,
      })
      const info = parseAppInfo(data)
      const connection: Connection = {
        targetId: randomUUID(),
        server: { ...profile, ...server },
        info,
        user: null,
        savedLogin: readSavedLogin(this.config.serverLogins[profile.id]),
      }
      const config = { ...this.config, activeServerId: profile.id }
      await this.configStore.save(config)
      this.config = config
      await this.destroyAccountRuntime()
      this.active = { ...connection, session: serverSession, credential: null }
      return connection
    })
  }

  sendCode(input: { targetId: string; email: string }): Promise<CodeResult> {
    return this.exclusive(async () => {
      const active = this.requireTarget(input?.targetId)
      if (!active.info.emailCodeLoginEnabled)
        throw new AuthFailure("method_disabled", "服务器未启用验证码登录")
      const email = normalizeEmail(input.email)
      const key = `${active.server.url}\n${email.toLowerCase()}`
      const remaining = Math.ceil(((this.cooldowns.get(key) ?? 0) - Date.now()) / 1000)
      if (remaining > 0) throw new AuthFailure("rate_limited", "请稍后再获取验证码", remaining)
      try {
        const data = await request(
          active.session,
          active.server.url,
          "/api/client/auth/email-code/request",
          { email },
        )
        if (
          !isRecord(data) ||
          !validSeconds(data.expires_in_seconds, 1) ||
          !validSeconds(data.retry_after_seconds, 0)
        ) {
          throw invalidResponse()
        }
        this.cooldowns.set(key, Date.now() + data.retry_after_seconds * 1000)
        return {
          expiresInSeconds: data.expires_in_seconds,
          retryAfterSeconds: data.retry_after_seconds,
        }
      } catch (error) {
        if (error instanceof AuthFailure && error.retryAfterSeconds)
          this.cooldowns.set(key, Date.now() + error.retryAfterSeconds * 1000)
        throw error
      }
    })
  }

  signIn(input: SignInInput): Promise<SignInResult> {
    return this.exclusive(async () => {
      const active = this.requireTarget(input?.targetId)
      if (active.user)
        throw new AuthFailure("already_authenticated", "当前账号已登录，请先退出登录")
      const email = normalizeEmail(input.email)
      const password = input.method === "password"
      if (
        !(password
          ? active.info.passwordLoginEnabled
          : input.method === "email-code" && active.info.emailCodeLoginEnabled)
      ) {
        throw new AuthFailure("method_disabled", "服务器未启用此登录方式")
      }
      if (
        typeof input.secret !== "string" ||
        (password ? !input.secret || input.secret.length > 4096 : !/^\d{8}$/.test(input.secret))
      ) {
        throw new AuthFailure("invalid_secret", password ? "请输入密码" : "请输入 8 位数字验证码")
      }
      let user: AuthUser
      let credential: NativeSessionCredential | null = null
      try {
        const data = await request(
          active.session,
          active.server.url,
          password ? "/api/client/auth/login" : "/api/client/auth/email-code/login",
          password ? { email, password: input.secret } : { email, code: input.secret },
          15_000,
          {
            headers: { [NATIVE_SESSION_HEADER]: NATIVE_SESSION_VERSION },
            omitOrigin: true,
          },
        )
        const nativeSession = parseNativeSession(data)
        credential = nativeSession.credential
        user = parseUser(
          await request(active.session, active.server.url, "/api/client/me", undefined, 15_000, {
            headers: { Authorization: `Bearer ${nativeSession.credential.token}` },
            omitOrigin: true,
          }),
        )
        if (nativeSession.user.id !== user.id)
          throw new AuthFailure("invalid_session", "登录会话与账号不一致，请重试")
        active.credential = credential
      } catch (error) {
        active.credential = null
        if (credential) {
          await this.revokeCredential(active, credential).catch(() => undefined)
        }
        throw error
      }
      active.user = user
      const savedLogin: StoredLogin = { method: input.method, email }
      if (password) {
        const encryptedPassword = encryptPassword(input.secret)
        if (encryptedPassword) savedLogin.encryptedPassword = encryptedPassword
      }
      const config = this.withRememberedAccount(
        {
          ...this.config,
          serverLogins: { ...this.config.serverLogins, [active.server.id]: savedLogin },
        },
        active,
      )

      try {
        await this.configStore.save(config)
        this.config = config

        active.savedLogin = readSavedLogin(this.config.serverLogins[active.server.id])
      } catch {
        // 登录信息记忆失败不影响已建立的认证会话。
      }
      await this.createAccountRuntime(active)
      return { user, savedLogin: active.savedLogin }
    })
  }

  signInThirdParty(input: ThirdPartySignInInput, parent: BrowserWindow): Promise<SignInResult> {
    return this.exclusive(async () => {
      const active = this.requireTarget(input?.targetId)
      if (active.user)
        throw new AuthFailure("already_authenticated", "当前账号已登录，请先退出登录")
      const provider = active.info.thirdPartyProviders.find(
        (item) => item.key === input?.providerKey,
      )
      if (!provider) throw new AuthFailure("invalid_provider", "第三方登录方式不存在或已停用")

      await clearServerAuthCookies(active.session, active.server.url)
      let credential: NativeSessionCredential | null = null
      try {
        const temporarySession = await openThirdPartyLoginWindow({
          serverSession: active.session,
          serverUrl: active.server.url,
          provider,
          parent,
        })
        try {
          credential = parseNativeCredential(
            await request(
              active.session,
              active.server.url,
              "/api/client/auth/native/exchange",
              {},
              15_000,
              {
                headers: {
                  Authorization: `Bearer ${temporarySession.token}`,
                  [NATIVE_SESSION_HEADER]: NATIVE_SESSION_VERSION,
                },
                omitOrigin: true,
              },
            ),
          )
        } catch (error) {
          await request(active.session, active.server.url, "/api/client/auth/logout", {}, 15_000, {
            headers: { Authorization: `Bearer ${temporarySession.token}` },
            omitOrigin: true,
          }).catch(() => undefined)
          throw error
        } finally {
          await clearServerAuthCookies(active.session, active.server.url)
        }
        const user = parseUser(
          await request(active.session, active.server.url, "/api/client/me", undefined, 15_000, {
            headers: { Authorization: `Bearer ${credential.token}` },
            omitOrigin: true,
          }),
        )
        active.credential = credential
        active.user = user
        await clearServerAuthCookies(active.session, active.server.url)

        try {
          const config = this.withRememberedAccount(this.config, active)
          await this.configStore.save(config)
          this.config = config
        } catch {
          // Token 记忆失败不影响已建立的认证会话。
        }
        await this.createAccountRuntime(active)
        return { user }
      } catch (error) {
        active.credential = null
        if (credential) await this.revokeCredential(active, credential).catch(() => undefined)
        await clearServerAuthCookies(active.session, active.server.url)
        throw error
      }
    })
  }

  signOut(targetId: string): Promise<null> {
    return this.exclusive(async () => {
      const active = this.requireTarget(targetId)
      const accountKey = active.user ? createAccountKey(active.server.url, active.user.id) : null
      this.signingOutTarget = active
      try {
        // 网络撤销可能需要数秒；先结束旧账号的本地交互。
        await this.accountEvents.onAccountInvalidated?.()
        if (this.refreshTask?.active === active) await this.refreshTask.promise
        if (active.credential) await this.revokeCredential(active, active.credential)
        await this.destroyAccountRuntime()
        await active.session.clearStorageData({ storages: ["cookies"] })
        await active.session.cookies.flushStore()
        if (accountKey) await this.forgetStoredAccount(accountKey).catch(() => undefined)
        active.user = null
        active.credential = null
        return null
      } finally {
        this.signingOutTarget = null
      }
    })
  }

  private async revokeCredential(active: ActiveConnection, credential: NativeSessionCredential) {
    try {
      await request(
        active.session,
        active.server.url,
        "/api/client/auth/native/revoke",
        { refresh_token: credential.refreshToken },
        15_000,
        {
          headers: { [NATIVE_SESSION_HEADER]: NATIVE_SESSION_VERSION },
          omitOrigin: true,
        },
      )
    } catch (error) {
      if (error instanceof AuthFailure && error.code === "unauthorized") return
      throw error
    }
  }

  private async initializeAccountRuntime(
    active: ActiveConnection,
    runtime: AccountRuntime,
    operation: () => Promise<void> = () => runtime.initialize(),
    resetOnFailure = true,
  ) {
    try {
      await operation()
      return null
    } catch (error) {
      if (
        this.accountRuntime === runtime &&
        (resetOnFailure || (error instanceof AuthFailure && isAuthenticationFailure(error.code)))
      ) {
        const credential = active.credential
        const accountKey = active.user ? createAccountKey(active.server.url, active.user.id) : null
        const cleanup = this.destroyAccountRuntime()
        active.user = null
        active.credential = null
        await cleanup
        if (credential) {
          await Promise.allSettled([
            this.revokeCredential(active, credential),
            clearServerAuthCookies(active.session, active.server.url),
            ...(accountKey ? [this.forgetStoredAccount(accountKey)] : []),
          ])
        }
      }
      throw error
    }
  }

  private async accessToken(active: ActiveConnection, previousToken?: string): Promise<string> {
    if (this.signingOutTarget === active) throw new AuthFailure("signing_out", "账号正在退出登录")
    if (this.active !== active || !active.credential)
      throw new AuthFailure("stale_target", "账号已切换，请重新登录")
    if (previousToken && active.credential.token !== previousToken) return active.credential.token
    if (!previousToken && Date.parse(active.credential.expiresAt) > Date.now() + 5 * 60_000)
      return active.credential.token
    if (this.refreshTask?.active === active) return (await this.refreshTask.promise).token
    const old = active.credential
    const task = (async () => {
      const next = parseNativeCredential(
        await request(
          active.session,
          active.server.url,
          "/api/client/auth/native/refresh",
          { refresh_token: old.refreshToken },
          15_000,
          {
            headers: { [NATIVE_SESSION_HEADER]: NATIVE_SESSION_VERSION },
            omitOrigin: true,
          },
        ),
      )
      if (this.active !== active || active.credential !== old)
        throw new AuthFailure("stale_target", "账号已切换，请重新登录")
      active.credential = next
      try {
        const config = this.withRememberedAccount(this.config, active)
        await this.configStore.save(config)
        this.config = config
      } catch (error) {
        active.credential = null
        throw error
      }
      return next
    })()
    this.refreshTask = { active, promise: task }
    void task
      .finally(() => {
        if (this.refreshTask?.promise === task) this.refreshTask = null
      })
      .catch(() => undefined)
    return (await task).token
  }

  refreshPushPresence() {
    this.accountRuntime?.refreshPushPresence()
  }

  private async createAccountRuntime(active: ActiveConnection) {
    if (this.accountRuntime) await this.destroyAccountRuntime()
    if (!active.user || !active.credential) {
      throw new AuthFailure("not_authenticated", "请重新登录账号")
    }
    this.accountRuntime = new AccountRuntime({
      userDataPath: this.userDataPath,
      targetId: active.targetId,
      serverUrl: active.server.url,
      userId: active.user.id,
      userName: active.user.name,
      userAvatar: active.user.avatar,
      session: active.session,
      token: (previousToken) => this.accessToken(active, previousToken),
      onSyncStateChange: this.accountEvents.onSyncStateChange,
      onDataChanged: this.accountEvents.onDataChanged,
      onConversationPresenceChanged: this.accountEvents.onConversationPresenceChanged,
      onIncomingMessage: this.accountEvents.onIncomingMessage,
      onMediaProgress: this.accountEvents.onMediaProgress,
      isDesktopActive: this.accountEvents.isDesktopActive,
    })
  }

  private requireAccountRuntime(): AccountRuntime {
    if (!this.accountRuntime) {
      throw new AuthFailure("account_not_ready", "账号数据尚未初始化")
    }
    return this.accountRuntime
  }

  private destroyAccountRuntime() {
    const integration = this.integrationRuntime
    this.integrationRuntime = undefined
    void integration?.client.then((client) => client.close()).catch(() => {})
    if (!this.accountRuntime) return
    // 换服、登录失效和登出都会丢弃旧账号的运行时。
    const cleanup = this.accountEvents.onAccountInvalidated?.()
    this.accountRuntime.close()
    this.accountRuntime = undefined
    return cleanup
  }

  private integrations(active: ActiveConnection) {
    if (this.integrationRuntime?.active === active) return this.integrationRuntime.client
    void this.integrationRuntime?.client.then((client) => client.close()).catch(() => {})
    const target = {
      serverId: active.server.id,
      serverUrl: active.server.url,
      userId: active.user!.id,
    }
    const assertCurrent = () => {
      if (
        this.active !== active ||
        active.server.url !== target.serverUrl ||
        active.user?.id !== target.userId
      )
        throw new AuthFailure("stale_target", "账号已切换")
    }
    const client = createDesktopIntegrations(target, async (operation, signal) => {
      assertCurrent()
      if (operation.action === "browser") {
        const config = operation.body?.configuration as import("../../../shared/meeting-page").MeetingLaunch | undefined
        const match = /^\/api\/v1\/meetings\/active\?offset=(\d+)$/.exec(operation.path)
        if (!this.presenceReader || !config || !match || operation.url !== config.url + operation.path || operation.method !== "GET")
          throw new AuthFailure("invalid_request", "会议读取请求无效")
        const result = await this.presenceReader(active.targetId, config, Number(match[1]))
        assertCurrent()
        if (signal.aborted) throw new AuthFailure("cancelled", "请求已取消")
        return result
      }
      if (operation.action === "external") {
        const result = await fetchDocumentCode(operation, signal)
        assertCurrent()
        return result
      }
      if (operation.action !== "chat") throw new Error("unsupported_host")
      const send = async (token: string) => {
        assertCurrent()
        const options: RequestInit = {
          method: operation.method,
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: operation.body ? JSON.stringify(operation.body) : undefined,
        }
        if (operation.method === "POST" && operation.path === "/auth/oidc-bootstrap")
          return fetchOIDCBootstrap(target.serverUrl, options)
        return active.session.fetch(target.serverUrl + "/api/client" + operation.path, options)
      }
      const token = await this.accessToken(active)
      let response = await send(token)
      if (response.status === 401) {
        await response.body?.cancel()
        response = await send(await this.accessToken(active, token))
      }
      const payload = (await response.json()) as {
        success?: boolean
        data?: unknown
        error?: string | { code?: string; message?: string }
      }
      assertCurrent()
      if (!response.ok || (!operation.raw && !payload.success))
        throw new AuthFailure(
          typeof payload.error === "string" ? payload.error : (payload.error?.code ?? "network"),
          (typeof payload.error === "object" && payload.error?.message) || "服务暂不可用",
        )
      return operation.raw ? payload : payload.data
    })
    this.integrationRuntime = { active, client }
    void client.then((sdk) => sdk.subscribe((event) => {
      if (this.active !== active) return
      if (event.name === "meeting.presence") this.accountEvents.onDataChanged({
        targetId: active.targetId, revision: 0, domains: [], conversationIds: [], meetingPresence: event.data,
      })
      if (event.name === "integrations.changed" && !event.data.meetingError && event.data.meetings)
        this.accountEvents.onDataChanged({ targetId: active.targetId, revision: 0, domains: [], conversationIds: [], meetingConfiguration: event.data.meetings })
    })).catch(() => {})
    void client.catch(() => {
      if (this.integrationRuntime?.client === client) this.integrationRuntime = undefined
    })
    return client
  }

  documentWorkspaceCredentials(targetId: unknown) {
    const active = this.requireTarget(targetId)
    if (!active.user || !active.credential) throw new AuthFailure("unauthorized", "请先登录")
    const current = async () => {
      if (this.active !== active) throw new AuthFailure("stale_target", "账号已切换")
      const sdk = await this.integrations(active)
      if (this.active !== active) throw new AuthFailure("stale_target", "账号已切换")
      return sdk
    }
    return {
      targetId: active.targetId,
      serverUrl: active.server.url,
      userId: active.user.id,
      workspace: async () => (await current()).documents.workspace(),
      reauthenticate: async (authorizeUrl: string, transaction: string, signal: AbortSignal) =>
        (await current()).documents.reauthenticate({ authorizeUrl, transaction }, { signal }),
      launch: async () => (await current()).meetings.launch(),
      openMeeting: async (path?: string, params?: Record<string, string>) =>
        (await current()).meetings.open({ path, params }),
      bootstrap: async (authorizeUrl: string, transaction: string, issuer: string) =>
        (await current()).identity.bootstrap({ authorizeUrl, transaction, issuer }),
      assertCurrent: async () => {
        await current()
      },
    }
  }

  private requireTarget(targetId: unknown): ActiveConnection {
    if (typeof targetId !== "string" || !this.active || targetId !== this.active.targetId) {
      throw new AuthFailure("stale_target", "服务器连接已变化，请重新连接后登录")
    }
    return this.active
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    await this.initialized
    if (this.busy) throw new AuthFailure("busy", "正在处理上一项操作，请稍候")
    this.busy = true
    try {
      return await operation()
    } finally {
      this.busy = false
    }
  }

  private withRememberedAccount(config: AppConfig, active: ActiveConnection): AppConfig {
    if (!active.user || !active.credential) return config
    const key = createAccountKey(active.server.url, active.user.id)
    const encryptedCredential = protectNativeSession(active.credential)
    const accountSessions = { ...config.accountSessions }
    if (encryptedCredential) {
      accountSessions[key] = {
        serverId: active.server.id,
        userId: active.user.id,
        userEmail: active.user.email,
        userName: active.user.name,
        encryptedCredential,
        lastUsedAt: Date.now(),
      }
    } else delete accountSessions[key]
    return {
      ...config,
      activeServerId: active.server.id,
      lastAccountKey: encryptedCredential ? key : null,
      accountSessions,
    }
  }

  private async forgetStoredAccount(accountKey: string) {
    if (!this.config.accountSessions[accountKey] && this.config.lastAccountKey !== accountKey)
      return
    const accountSessions = { ...this.config.accountSessions }
    delete accountSessions[accountKey]
    const config = {
      ...this.config,
      accountSessions,
      lastAccountKey: this.config.lastAccountKey === accountKey ? null : this.config.lastAccountKey,
    }
    await this.configStore.save(config)
    this.config = config
  }
}

export async function authResult<T>(operation: () => Promise<T>): Promise<AuthResult<T>> {
  try {
    return { ok: true, data: await operation() }
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof AuthFailure
          ? { code: error.code, message: error.message, retryAfterSeconds: error.retryAfterSeconds }
          : { code: "internal", message: "操作未完成，请重试" },
    }
  }
}
