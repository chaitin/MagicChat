import type { ServerTarget } from "@/core/server-target"
import type { LoginCredentials, SDKEvent, SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { sdkServerTarget, savedForTarget } from "@/adapters/sdk/target"

type Account = SDKSession["account"]
type AccountIndex = Pick<SDKManager, "list" | "current">

export function terminalFailure(event: SDKEvent) {
  if (event.name !== "sync.failed") return false
  const data = event.data
  return data?.scope === "engine" || data?.scope === "history" || data?.marked === false
}

type ClientIdentity = Pick<SDKSession["client"], "subscribe">
const localSessions = new WeakSet<ClientIdentity>()
export function needsVerification(client: ClientIdentity) {
  return localSessions.has(client)
}
export function unavailableNetwork(error: unknown) {
  return ["offline", "timeout", "network"].includes((error as { code?: string })?.code ?? "")
}
export async function verifyWorkspace(sdk: SDKManager, session: SDKSession) {
  if (!needsVerification(session.client) || sdk.current()?.client !== session.client) return false
  const next = await sdk.switchTo(session.account.key)
  if (
    next.client !== session.client ||
    next.account.key !== session.account.key ||
    sdk.current()?.client !== session.client
  )
    throw Error("account_mismatch")
  localSessions.delete(session.client)
  return true
}

// 只认仍在服务器列表中、标识和规范化地址都匹配的独立包登录。不能按最近时间跨服猜测。
export function serverForAccount<T extends ServerTarget>(servers: T[], account: Account) {
  if (!account.userId || account.user.id !== account.userId) return undefined
  return servers.find((server) => {
    try {
      const target = sdkServerTarget(server)
      return target.serverId === account.serverId && target.serverUrl === account.serverUrl
    } catch {
      return false
    }
  })
}

export async function configuredAccounts<T extends ServerTarget>(
  sdk: Pick<AccountIndex, "list">,
  servers: T[],
) {
  const rows = await sdk.list()
  return rows
    .flatMap((account) => {
      const server = serverForAccount(servers, account)
      return server ? [{ account, server }] : []
    })
    .sort((a, b) => b.account.lastUsedAt - a.account.lastUsedAt)
}

// 同一账号重登时 key 不变，必须按 Client 实例拦截旧回调。SDK 会先将失效实例置空再发失效事件。
export function subscribeAccount(
  sdk: Pick<SDKManager, "current">,
  session: SDKSession,
  receive: Parameters<SDKSession["client"]["subscribe"]>[0],
) {
  let live = true
  const stop = session.client.subscribe((event) => {
    if (!live) return
    const current = sdk.current()
    const terminal = event.name === "auth.expired" || terminalFailure(event)
    if (current?.client !== session.client && (current || !terminal)) return
    if (terminal) live = false
    receive(event)
  })
  return () => {
    live = false
    stop()
  }
}

export async function savedAccounts(sdk: Pick<AccountIndex, "list">, server: ServerTarget) {
  const target = sdkServerTarget(server)
  return savedForTarget(await sdk.list(), target)
    .filter((row) => row.userId && row.user.id === row.userId)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.key.localeCompare(b.key))
}

// 确认框打开期间列表可能已变化；不能拿旧行号、跨服账号或普通账号做删除目标。
export async function removeSavedAccount(
  sdk: AccountIndex & Pick<SDKManager, "remove">,
  server: ServerTarget,
  key: string,
  signal: AbortSignal,
) {
  const rows = await savedAccounts(sdk, server)
  if (signal.aborted) throw Error("cancelled")
  if (!rows.some((row) => row.key === key)) throw Error("account_not_found")
  await sdk.remove(key)
}

export type AccountAction =
  | { type: "recent" }
  | { type: "switch"; key: string }
  | { type: "login"; credentials: LoginCredentials }

export async function activateAccount(
  sdk: SDKManager,
  server: ServerTarget,
  action: AccountAction | { type: "authorized"; account: Account },
  signal: AbortSignal,
  wasOffline = false,
  allowLocal = false,
) {
  const target = sdkServerTarget(server)
  const previous = sdk.current()
  let expected: Account | undefined
  if (action.type !== "login") {
    if (action.type === "recent") expected = (await savedAccounts(sdk, server))[0]
    else if (action.type === "authorized") expected = action.account
    else expected = (await sdk.getSavedAccount(action.key)) ?? undefined
    if (
      !expected ||
      (action.type === "switch" && expected.key !== action.key) ||
      expected.serverId !== target.serverId ||
      expected.serverUrl !== target.serverUrl ||
      !expected.userId ||
      expected.user.id !== expected.userId
    )
      throw Error("account_not_found")
  }
  if (signal.aborted) throw Error("cancelled")
  if (previous && expected?.key === previous.account.key) return previous
  try {
    let next: SDKSession
    try {
      next =
        action.type === "login"
          ? await sdk.login({ ...action.credentials, ...target }, signal)
          : action.type === "recent"
            ? await sdk.restore(expected!.key)
            : await sdk.switchTo(expected!.key)
    } catch (error) {
      // 仅冷启动且网络不可用时，恢复用户选定的原账号，不允许切换或认证失败时降级。
      if (
        !allowLocal ||
        !expected ||
        previous ||
        !unavailableNetwork(error) ||
        signal.aborted ||
        sdk.current() ||
        !sdk.canOpenOffline ||
        !(await sdk.canOpenOffline(expected.key))
      )
        throw error
      if (signal.aborted || sdk.current()) throw Error("cancelled")
      next = await sdk.restore(expected.key, { online: false })
      localSessions.add(next.client)
    }
    const { account } = next
    if (
      signal.aborted ||
      account.serverId !== target.serverId ||
      account.serverUrl !== target.serverUrl ||
      account.user.id !== account.userId ||
      (expected && (account.key !== expected.key || account.userId !== expected.userId)) ||
      sdk.current()?.client !== next.client
    ) {
      if (sdk.current()?.client === next.client) await sdk.close()
      throw Error("account_mismatch")
    }
    return next
  } catch (error) {
    // 验证失败时管理器会保留原实例；若原实例已关闭且新实例上线失败，只尝试恢复原账号一次。
    if (previous && !sdk.current() && !signal.aborted) {
      // 跨服务器切换失败时，回退目标来自原实例，不得拿新选中的服务器筛选。
      const rows = savedForTarget(await sdk.list().catch(() => []), previous.account)
      const old = rows.find(
        (row) =>
          row.key === previous.account.key &&
          row.userId === previous.account.userId &&
          row.user.id === row.userId,
      )
      if (old && !signal.aborted) {
        const local = needsVerification(previous.client)
        const recovered = await sdk.restore(old.key, { online: !(wasOffline || local) }).catch(() => null)
        if (local && recovered) localSessions.add(recovered.client)
        if (
          recovered &&
          (recovered.account.key !== old.key ||
            recovered.account.userId !== old.userId ||
            recovered.account.serverUrl !== old.serverUrl ||
            recovered.account.serverId !== old.serverId)
        ) {
          await sdk.close()
          throw Error("account_mismatch")
        }
      }
    }
    throw error
  }
}
