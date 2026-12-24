import type { ServerConfig } from "@/core/server-model"
import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { activateAccount, serverForAccount, type AccountAction } from "./accounts"
import { sdkServerId, sdkServerTarget } from "@/adapters/sdk/target"
import { isExpiredLogin } from "./login-assistance"

export const autoKey = "@magicchat/sdk/auto-account/v1"
const disabled = "off"
type Preferences = {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
}

export async function automaticAccount(storage: Pick<Preferences, "getItem">) {
  const key = await storage.getItem(autoKey)
  return key === disabled ? null : key
}

// iOS 删除失败时内存可能已经清空，再删一次不会重写清单。显式写入短值每次都会落盘。
export async function disableAutoRestore(storage: Preferences) {
  try {
    await storage.setItem(autoKey, disabled)
    if ((await storage.getItem(autoKey)) !== disabled) throw Error("unconfirmed")
  } catch {
    throw Error("auto_clear_failed")
  }
}

// 开关显示已开启之前，确认原生账号和授权键都能从本机读回。
export async function rememberSession(storage: Preferences, sdk: SDKManager, session: SDKSession) {
  const { account, client } = session
  const saved = await sdk.getSavedAccount(account.key)
  if (
    !saved ||
    saved.key !== account.key ||
    saved.userId !== account.userId ||
    saved.user.id !== account.userId ||
    saved.serverId !== account.serverId ||
    saved.serverUrl !== account.serverUrl ||
    sdk.current()?.client !== client
  )
    throw Error("auto_account_unavailable")
  try {
    await storage.setItem(autoKey, account.key)
    if ((await storage.getItem(autoKey)) !== account.key || sdk.current()?.client !== client)
      throw Error("auto_save_failed")
  } catch {
    await disableAutoRestore(storage).catch(() => {})
    throw Error("auto_save_failed")
  }
}

export async function activateWorkspaceAccount({
  sdk,
  storage,
  server,
  servers,
  action,
  remember,
  signal,
  wasOffline,
  checkRecovery,
}: {
  sdk: SDKManager
  storage: Preferences
  server: ServerConfig
  servers: ServerConfig[]
  action: AccountAction
  remember?: boolean
  signal: AbortSignal
  wasOffline: boolean
  checkRecovery: (sdk: SDKManager, session: SDKSession) => Promise<void>
}) {
  const previousKey = await storage.getItem(autoKey)
  if (signal.aborted) throw Error("cancelled")
  const session = await activateAccount(sdk, server, action, signal, wasOffline, true)
  if (signal.aborted) throw Error("cancelled")
  await checkRecovery(sdk, session)
  if (signal.aborted || sdk.current()?.client !== session.client) throw Error("cancelled")
  const match = serverForAccount(servers, session.account)
  if (!match) {
    await sdk.close()
    throw Error("account_mismatch")
  }
  // 验证失败可能保留原实例，也可能由 SDK 重开原账号。只在交接成功后按实际账号处理授权。
  // 未指定偏好时沿用同一账号的授权；显式关闭必须删除并读回验证，即使恢复的是原账号。
  const automatic = remember !== false && action.type !== "login" && previousKey === session.account.key
  if (previousKey && !automatic) {
    try {
      await disableAutoRestore(storage)
    } catch {
      // 不能让新账号显示已切换成功，重启却静默恢复旧账号。
      if (sdk.current()?.client === session.client) await sdk.close()
      throw Error("auto_clear_failed")
    }
    if (signal.aborted || sdk.current()?.client !== session.client) throw Error("cancelled")
  }
  return { session, server: match, automatic }
}

// 自动恢复是显式授权给一个账号的，不能退回到最近使用的另一个账号。
export async function resumeWorkspace(
  sdk: SDKManager,
  servers: ServerConfig[],
  key: string | null,
  signal: AbortSignal,
  onExpired?: (account: SDKSession["account"]) => void,
) {
  if (!key || key === disabled || signal.aborted || sdk.current()) return null
  const saved = await sdk.getSavedAccount(key)
  if (!saved || saved.key !== key || signal.aborted || sdk.current()) return null
  const server = serverForAccount(servers, saved)
  if (!server) return null
  try {
    return await activateAccount(sdk, server, { type: "authorized", account: saved }, signal, false, true)
  } catch (error) {
    if (!signal.aborted && !sdk.current() && isExpiredLogin(error)) onExpired?.(saved)
    throw error
  }
}

export async function endWorkspaceSession(
  sdk: SDKManager,
  session: SDKSession,
  logout: boolean,
  disableAuto: () => Promise<void>,
) {
  if (sdk.current()?.client !== session.client) throw Error("account_mismatch")
  // 偏好清理即使没有及时返回，也不能阻塞 SDK 的断开和撤销。
  let timer: ReturnType<typeof setTimeout> | undefined
  const cleanup = Promise.race([
    Promise.resolve()
      .then(disableAuto)
      .then(
        () => true,
        () => false,
      ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 2000)
    }),
  ]).finally(() => clearTimeout(timer))
  if (!logout) {
    await sdk.close()
    return {
      confirmed: false,
      status: (await cleanup) ? "已关闭并保留登录。" : "连接已关闭，自动恢复设置未能清除，请检查本机存储。",
    }
  }
  try {
    await sdk.logout()
  } catch (error) {
    if (
      sdk.current() ||
      (error as { code?: string })?.code === "local_logout_unconfirmed" ||
      (error as Error)?.message === "sdk_close_unconfirmed"
    )
      throw error
    return { confirmed: false, status: "本机已退出，未能确认服务端会话是否已撤销。" }
  }
  const confirmed = await cleanup
  return {
    confirmed,
    status: confirmed ? "已退出当前账号。" : "已退出，自动恢复设置清理失败，本机登录已移除。",
  }
}

// 即使更改地址也不能让原登录从列表消失，必须先显式移除对应登录。
export async function canChangeServer(sdk: Pick<SDKManager, "list">, server: ServerConfig) {
  if (server.isBuiltIn) return false
  const serverId = sdkServerId(server.id)
  return !(await sdk.list()).some((account) => account.serverId === serverId)
}

export function validSDKServer(url: string) {
  try {
    sdkServerTarget({ id: "check", url })
    return true
  } catch {
    return false
  }
}
