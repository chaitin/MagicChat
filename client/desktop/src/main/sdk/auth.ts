import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { safeStorage, session, shell, type BrowserWindow } from "electron"
import {
  AuthFailure,
  normalizeServer,
  type Connection,
  type SaveServerInput,
  type SignInInput,
  type SignInResult,
  type ThirdPartySignInInput,
} from "../../shared/auth"
import type { ContentZoom, ThemePreference } from "../../shared/desktop"
import { AppConfigStore, type StoredLogin } from "../auth/app-config-store"
import { AppSettingsManager } from "../auth/app-settings-manager"
import { ServerManager } from "../auth/server-manager"
import { encryptPassword, readSavedLogin } from "../auth/login-credential"
import { openThirdPartyLoginWindow } from "../auth/third-party-auth"
import { authorizeInBrowser } from "../auth/browser-login"
import { createAccountOwner } from "./owner"

type DesktopSDK = Pick<
  typeof import("@magicchat/client-sdk/desktop"),
  "createAccountManager" | "createDesktopPreferences" | "createAuth" | "desktopResources"
>

export async function sdkAccounts(
  root: string,
  resourceRoot: string,
  ended: (id: string, problem: AuthFailure) => void,
  localOnly: boolean,
  focusedWriter?: () => boolean,
  onBound?: (session: import("./reminders").DesktopSession) => void,
  beforeLeave?: (targetId: string) => void | Promise<void>,
  applicationRoute?: import("@magicchat/client-sdk/desktop").AccountOptions["applicationRoute"],
) {
  const entry = pathToFileURL(join(resourceRoot, "sdk", "entry.mjs")).href
  const sdk: DesktopSDK = await import(/* @vite-ignore */ entry)
  const directory = join(root, "sdk")
  // 只有专用收发目录才允许 SDK 恢复自己已受理的队列，不能在只读目录原地解除保护。
  const manager = sdk.createAccountManager({
    directory,
    safeStorage,
    requireEmptyQueue: !focusedWriter,
    applicationRoute: focusedWriter ? applicationRoute : undefined,
  })
  const preferences = sdk.createDesktopPreferences(directory).app
  const key = "desktop.active-account.v1"
  const store = new AppConfigStore(root)
  let config = await store.load()
  const get = () => config,
    set = (next: typeof config) => {
      config = next
    }
  const settings = new AppSettingsManager(store, get, set)
  const auth: DesktopSDK["createAuth"] = (target) => {
    if (localOnly && new URL(target.serverUrl).hostname !== "127.0.0.1")
      throw new AuthFailure("invalid_server", "本次验证只允许本机回环服务")
    return sdk.createAuth(target)
  }
  const servers = new ServerManager(
    store,
    get,
    set,
    () => {},
    (profile) =>
      auth({ serverId: profile.id, serverUrl: profile.url }).getInfo(AbortSignal.timeout(3000)),
  )
  const owner = createAccountOwner({
    manager,
    focusedWriter,
    onBound,
    beforeLeave,
    auth,
    servers: () => config.servers,
    ended,
    recovery: {
      async read() {
        try {
          return await preferences.get(key)
        } catch {
          throw new AuthFailure("storage", "无法读取上次登录的账号")
        }
      },
      async save(value) {
        try {
          await preferences.set(key, value)
        } catch {
          throw new AuthFailure("storage", "无法保存账号恢复设置")
        }
      },
    },
  })
  const save = async (next: typeof config) => {
    await store.save(next)
    set(next)
  }
  const signedIn = (connection: Connection): SignInResult => ({
    user: connection.user!,
    targetId: connection.targetId,
  })
  let thirdParty: { targetId: string; cancel: () => void } | undefined
  return {
    getInfo: async (targetId: string) => owner.info(targetId),
    getServer: async () => servers.activeProfile(),
    getServers: async () => servers.catalog(),
    checkServer: (id: string) => servers.inspect(servers.getProfile(id)),
    checkServers: () => Promise.all(config.servers.map((profile) => servers.inspect(profile))),
    saveServer: (input: SaveServerInput) =>
      owner.run(async () => {
        const { url } = normalizeServer(input)
        auth({ serverId: input?.id ?? "new", serverUrl: url })
        if (input?.id && servers.getProfile(input.id).url !== url)
          await owner.protectServer(input.id)
        return servers.save(input)
      }),
    deleteServer: (id: string) =>
      owner.run(async () => {
        await owner.protectServer(id)
        return servers.delete(id)
      }),
    restoreLastSession: () =>
      owner.run(async () => ({ catalog: servers.catalog(), connection: await owner.restore() })),
    connect: (id: string) =>
      owner.run(async () => {
        const profile = servers.getProfile(id)
        const connection = await owner.connect(profile)
        await save({ ...config, activeServerId: id })
        return { ...connection, savedLogin: readSavedLogin(config.serverLogins[id]) }
      }),
    sendCode: (input: { targetId: string; email: string }) =>
      owner.run(() => owner.sendCode(input?.targetId, input?.email)),
    signIn: (input: SignInInput) =>
      owner.run(async () => {
        const connection = await owner.login(input)
        const login: StoredLogin = { method: input.method, email: input.email.trim() }
        if (input.method === "password") login.encryptedPassword = encryptPassword(input.secret)
        // 表单记忆与 SDK 认证分开。记忆失败不能把已经成功的登录误报成可重试的操作。
        try {
          await save({
            ...config,
            serverLogins: { ...config.serverLogins, [connection.server.id]: login },
          })
        } catch {
          console.warn("无法更新登录表单偏好")
        }
        owner.initialize(connection.targetId)
        return signedIn(connection)
      }),
    signInThirdParty: (input: ThirdPartySignInInput, parent: BrowserWindow) =>
      owner.run(async () => {
        const controller = new AbortController()
        const cancel = () => controller.abort()
        thirdParty = { targetId: input.targetId, cancel }
        parent.once("closed", cancel)
        parent.webContents.once("did-start-loading", cancel)
        parent.webContents.once("render-process-gone", cancel)
        try {
          const connection = await owner.thirdParty(
            input,
            (server, name) => async (authorization) => {
              // 隔离验收绝不唤起外部程序。旧服务器未声明能力时继续使用原有独立会话。
              if (authorization.desktopBrowser && !localOnly) {
                try {
                  return await authorizeInBrowser(
                    server.url,
                    input.providerKey,
                    authorization.desktopBrowser,
                    authorization.signal,
                    (url) => shell.openExternal(url),
                  )
                } finally {
                  if (
                    !controller.signal.aborted &&
                    !authorization.signal.aborted &&
                    !parent.isDestroyed()
                  ) {
                    if (parent.isMinimized()) parent.restore()
                    parent.show()
                    parent.focus()
                  }
                }
              }
              const partition = session.fromPartition("sdk-auth-" + randomUUID())
              partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
              partition.setPermissionCheckHandler(() => false)
              try {
                const temporary = await openThirdPartyLoginWindow({
                  parent,
                  serverUrl: server.url,
                  serverSession: partition,
                  provider: { name, key: input.providerKey },
                  authorization,
                })
                return { callbackUrl: authorization.callbackUrl, token: temporary.token }
              } finally {
                await partition.clearStorageData({ storages: ["cookies"] })
              }
            },
            controller.signal,
          )
          return signedIn(connection)
        } finally {
          thirdParty = undefined
          parent.removeListener("closed", cancel)
          if (!parent.isDestroyed()) {
            parent.webContents.removeListener("did-start-loading", cancel)
            parent.webContents.removeListener("render-process-gone", cancel)
          }
        }
      }),
    async cancelThirdParty(targetId: string) {
      if (thirdParty && thirdParty.targetId === targetId) thirdParty.cancel()
      return null
    },
    list: () => owner.run(() => owner.list()),
    switchTo: (input: { targetId: string | null; key: string }) =>
      owner.run(() => owner.switchTo(input)),
    initialize: async (id: string) => owner.initialize(id),
    reader: owner.reader,
    recordingTarget: owner.recordingTarget,
    workspace: owner.workspace,
    requestApplicationJSON: manager.requestApplicationJSON,
    resources: sdk.desktopResources,
    releaseReader: owner.releaseReader,
    stopTyping: owner.stopTyping,
    signOut: (id: string) => owner.run(() => owner.leave(id, true)),
    leave: (id: string) => owner.run(() => owner.leave(id, false)),
    getAppSettings: async () => settings.get(),
    setShortcuts: (next: Parameters<typeof settings.setShortcuts>[0]) =>
      owner.run(() => settings.setShortcuts(next)),
    setNotifications: (next: Parameters<typeof settings.setNotifications>[0]) =>
      owner.run(() => settings.setNotifications(next)),
    setTheme: (theme: ThemePreference) => owner.run(() => settings.setTheme(theme)),
    setContentZoom: (zoom: ContentZoom) => owner.run(() => settings.setContentZoom(zoom)),
    close: owner.close,
  }
}
