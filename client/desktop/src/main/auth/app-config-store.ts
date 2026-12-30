import { createHash } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import {
  AuthFailure,
  OFFICIAL_SERVER_ID,
  OFFICIAL_SERVER_URL,
  isRecord,
  normalizeEmail,
  normalizeServer,
  normalizeServerName,
  type ServerPreference,
  type ServerProfile,
} from "../../shared/auth"
import {
  DEFAULT_SHORTCUTS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_CONTENT_ZOOM,
  CONTENT_ZOOM_VERSION,
  normalizeContentZoom,
  normalizeNotificationSettings,
  type ContentZoom,
  type NotificationSettings,
  type ShortcutSettings,
  type ThemePreference,
} from "../../shared/desktop"

export const MAX_SERVERS = 20

export type StoredLogin = {
  method: "password" | "email-code"
  email: string
  encryptedPassword?: string
}

export type StoredAccountSession = {
  serverId: string
  userId: string
  userEmail: string
  userName: string
  encryptedCredential: string
  lastUsedAt: number
}

export type AppConfig = {
  version: 1
  theme: ThemePreference
  contentZoom: ContentZoom
  contentZoomVersion: typeof CONTENT_ZOOM_VERSION
  shortcuts: ShortcutSettings
  notifications: NotificationSettings
  activeServerId: string
  servers: ServerProfile[]
  serverLogins: Record<string, StoredLogin>
  accountSessions: Record<string, StoredAccountSession>
  lastAccountKey: string | null
}

const officialServer: ServerProfile = {
  id: OFFICIAL_SERVER_ID,
  name: "演示服务器",
  url: OFFICIAL_SERVER_URL,
  builtin: true,
}

export function createDefaultAppConfig(): AppConfig {
  return {
    version: 1,
    theme: "system",
    contentZoom: DEFAULT_CONTENT_ZOOM,
    contentZoomVersion: CONTENT_ZOOM_VERSION,
    shortcuts: { ...DEFAULT_SHORTCUTS },
    notifications: { ...DEFAULT_NOTIFICATION_SETTINGS },
    activeServerId: OFFICIAL_SERVER_ID,
    servers: [officialServer],
    serverLogins: {},
    accountSessions: {},
    lastAccountKey: null,
  }
}

export function accountKey(serverUrl: string, userId: string) {
  return createHash("sha256").update(serverUrl).update("\0").update(userId).digest("hex")
}

export class AppConfigStore {
  private readonly filePath: string

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, "app-config.json")
  }

  async load(): Promise<AppConfig> {
    const fallback = createDefaultAppConfig()
    try {
      let source: string
      for (let attempt = 0; ; attempt++) {
        try {
          source = await readFile(this.filePath, "utf8")
          break
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code
          if (attempt >= 2 || !["EBUSY", "EACCES", "EPERM", "EAGAIN"].includes(code ?? "")) {
            throw error
          }
          await delay(100 * (attempt + 1))
        }
      }
      const stored: unknown = JSON.parse(source)
      if (!isRecord(stored) || stored.version !== 1 || !Array.isArray(stored.servers)) {
        throw new AuthFailure("storage", "本地配置格式不正确，无法读取服务器列表")
      }

      const servers: ServerProfile[] = [officialServer]
      const ids = new Set([OFFICIAL_SERVER_ID])
      const urls = new Set([OFFICIAL_SERVER_URL])
      for (const value of stored.servers.slice(0, MAX_SERVERS)) {
        if (!isRecord(value) || value.builtin === true || typeof value.id !== "string") continue
        if (!value.id || value.id.length > 128 || ids.has(value.id)) continue
        try {
          const name = normalizeServerName(value.name)
          const server = normalizeServer(value as ServerPreference)
          if (urls.has(server.url)) continue
          servers.push({ id: value.id, name, ...server, builtin: false })
          ids.add(value.id)
          urls.add(server.url)
        } catch {
          // 单条损坏配置不影响其余服务器和官方入口。
        }
      }

      const serverLogins: Record<string, StoredLogin> = {}
      if (isRecord(stored.serverLogins)) {
        for (const [serverId, value] of Object.entries(stored.serverLogins).slice(0, MAX_SERVERS)) {
          if (!ids.has(serverId) || !isRecord(value)) continue
          if (value.method !== "password" && value.method !== "email-code") continue
          try {
            const email = normalizeEmail(value.email)
            const encryptedPassword =
              typeof value.encryptedPassword === "string" &&
              value.encryptedPassword.length <= 16_384
                ? value.encryptedPassword
                : undefined
            serverLogins[serverId] = {
              method: value.method,
              email,
              ...(value.method === "password" && encryptedPassword ? { encryptedPassword } : {}),
            }
          } catch {
            // 单条损坏的登录信息不影响服务器和其他配置。
          }
        }
      }

      const accountSessions: Record<string, StoredAccountSession> = {}
      if (isRecord(stored.accountSessions)) {
        for (const [key, value] of Object.entries(stored.accountSessions).slice(0, 100)) {
          if (!/^[a-f0-9]{64}$/.test(key) || !isRecord(value)) continue
          if (
            typeof value.serverId !== "string" ||
            !ids.has(value.serverId) ||
            typeof value.userId !== "string" ||
            !value.userId ||
            value.userId.length > 128 ||
            typeof value.encryptedCredential !== "string" ||
            !value.encryptedCredential ||
            value.encryptedCredential.length > 32_768 ||
            typeof value.lastUsedAt !== "number" ||
            !Number.isFinite(value.lastUsedAt)
          ) {
            continue
          }
          const accountServer = servers.find((server) => server.id === value.serverId)
          if (!accountServer || accountKey(accountServer.url, value.userId) !== key) continue
          accountSessions[key] = {
            serverId: value.serverId,
            userId: value.userId,
            userEmail:
              typeof value.userEmail === "string" && value.userEmail.length <= 254
                ? value.userEmail
                : "",
            userName:
              typeof value.userName === "string" && value.userName.length <= 300
                ? value.userName
                : "",
            encryptedCredential: value.encryptedCredential,
            lastUsedAt: value.lastUsedAt,
          }
        }
      }
      const lastAccountKey =
        typeof stored.lastAccountKey === "string" && accountSessions[stored.lastAccountKey]
          ? stored.lastAccountKey
          : null
      const storedRecording = isRecord(stored.shortcuts) ? stored.shortcuts.recordScreen : undefined
      const shortcuts: ShortcutSettings = {
        showWindow:
          isRecord(stored.shortcuts) &&
          typeof stored.shortcuts.showWindow === "string" &&
          stored.shortcuts.showWindow.length <= 64
            ? stored.shortcuts.showWindow
            : DEFAULT_SHORTCUTS.showWindow,
        screenshot:
          isRecord(stored.shortcuts) &&
          typeof stored.shortcuts.screenshot === "string" &&
          stored.shortcuts.screenshot.length <= 64
            ? stored.shortcuts.screenshot
            : DEFAULT_SHORTCUTS.screenshot,
        recordScreen:
          typeof storedRecording === "string" && storedRecording.length <= 64
            ? storedRecording
            : DEFAULT_SHORTCUTS.recordScreen,
        search:
          isRecord(stored.shortcuts) &&
          typeof stored.shortcuts.search === "string" &&
          stored.shortcuts.search.length <= 64
            ? stored.shortcuts.search
            : DEFAULT_SHORTCUTS.search,
      }
      // 老配置可能已将 Alt+R 用作其他动作，保留用户原来的绑定。
      if (
        [shortcuts.showWindow, shortcuts.screenshot, shortcuts.search].some(
          (value) => value.toLowerCase() === shortcuts.recordScreen.toLowerCase(),
        )
      )
        shortcuts.recordScreen = ""
      const theme =
        stored.theme === "light" || stored.theme === "dark" || stored.theme === "system"
          ? stored.theme
          : "system"
      const activeServerId =
        typeof stored.activeServerId === "string" && ids.has(stored.activeServerId)
          ? stored.activeServerId
          : OFFICIAL_SERVER_ID
      const notifications = normalizeNotificationSettings(stored.notifications)
      const config: AppConfig = {
        version: 1,
        theme,
        contentZoom: normalizeContentZoom(stored.contentZoom, stored.contentZoomVersion),
        contentZoomVersion: CONTENT_ZOOM_VERSION,
        shortcuts,
        notifications,
        activeServerId,
        servers,
        serverLogins,
        accountSessions,
        lastAccountKey,
      }
      if (
        isRecord(stored.accountSessions) &&
        Object.values(stored.accountSessions).some(
          (value) => isRecord(value) && typeof value.token === "string",
        )
      ) {
        await this.save(config)
      }
      return config
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return fallback
      if (error instanceof SyntaxError) {
        throw new AuthFailure("storage", "本地配置文件损坏，无法读取服务器列表")
      }
      throw new AuthFailure("storage", "无法读取本地配置，请重试或检查用户数据目录权限")
    }
  }

  async save(config: AppConfig) {
    try {
      await mkdir(path.dirname(this.filePath), { recursive: true })
      await writeFile(`${this.filePath}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 })
      await rename(`${this.filePath}.tmp`, this.filePath)
    } catch {
      throw new AuthFailure("storage", "无法保存登录配置，请检查用户数据目录的写入权限")
    }
  }
}
