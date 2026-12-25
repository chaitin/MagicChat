import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import type { ServerConfig } from "@/core/server-model"
import { activateAccount, configuredAccounts, needsVerification, serverForAccount } from "./accounts"
import { automaticAccount, disableAutoRestore, endWorkspaceSession, rememberSession, type Preferences } from "./account-recovery"

type Account = SDKSession["account"]
export type ConfirmExit = (plan: {
  account: Account
  current: boolean
  canRevoke: boolean
  next?: Account
}) => Promise<"cancel" | "remove" | "logout">

function matches(a: Account | undefined | null, b: Account) {
  return (
    a?.key === b.key &&
    a.lastUsedAt === b.lastUsedAt &&
    a.userId === b.userId &&
    a.user.id === b.userId &&
    a.serverId === b.serverId &&
    a.serverUrl === b.serverUrl
  )
}

// 只提供一个已配置且本机仍有效的候选。读取候选失败不应阻止用户退出当前账号。
async function candidate(sdk: SDKManager, servers: ServerConfig[], current: Account, signal: AbortSignal) {
  if (!sdk.canOpenOffline) return
  for (const { account } of await configuredAccounts(sdk, servers)) {
    if (signal.aborted) return
    if (account.key !== current.key && (await sdk.canOpenOffline(account.key))) return account
  }
}

export async function exitAccount({
  sdk,
  servers,
  session,
  account,
  confirm,
  signal,
  offline,
  storage,
  checkRecovery,
}: {
  sdk: SDKManager
  servers: ServerConfig[]
  session: SDKSession | null
  account: Account
  confirm: ConfirmExit
  signal: AbortSignal
  offline: () => boolean
  storage: Preferences
  checkRecovery: (manager: SDKManager, next: SDKSession) => Promise<void>
}) {
  const current = session?.account.key === account.key
  async function clearAuto() {
    if (current || (await automaticAccount(storage)) === account.key) await disableAutoRestore(storage)
  }
  const active = () => !signal.aborted && sdk.current()?.client === session?.client
  const online = () => !offline() && (!session || !needsVerification(session.client))
  if (!active() || (!current && !serverForAccount(servers, account))) throw Error("account_changed")
  const next =
    current && online() ? await candidate(sdk, servers, account, signal).catch(() => undefined) : undefined
  if (!active()) return
  const canRevoke = current || (!!sdk.logoutSaved && online())
  const action = await confirm({ account, current, canRevoke, next })
  if (action === "cancel" || !active()) return
  const selected = current ? sdk.current()?.account : await sdk.getSavedAccount(account.key)
  if (!active() || !matches(selected, account)) throw Error("account_changed")

  if (action === "remove") {
    if (current || !session) await clearAuto()
    if (!active()) return
    await sdk.remove(account.key)
    return { status: "仅移除了本机登录，未撤销服务端会话。", closed: current }
  }
  if (!current) {
    if (!canRevoke || !sdk.logoutSaved || !online()) throw Error("saved_logout_unavailable")
    if (!session) await clearAuto()
    if (!active()) return
    const revoked = await sdk.logoutSaved(account.key, account.lastUsedAt)
    return { status: revoked ? "" : "已移除本机登录，服务端撤销未确认。", closed: false }
  }

  const result = await endWorkspaceSession(sdk, session, true, clearAuto)
  const closed = { status: result.status, closed: true }
  if (!result.confirmed || !next || !online() || signal.aborted || sdk.current()) return closed
  // 仅在用户明确选择「登出并切换」且新账号校验通过后，才记住新账号。
  let activated: SDKSession | undefined
  try {
    const server = serverForAccount(servers, next)
    if (!server || !matches(await sdk.getSavedAccount(next.key), next) || signal.aborted || sdk.current())
      throw Error("account_changed")
    activated = await activateAccount(sdk, server, { type: "authorized", account: next }, signal)
    await checkRecovery(sdk, activated)
    if (signal.aborted || sdk.current()?.client !== activated.client) throw Error("account_changed")
    await rememberSession(storage, sdk, activated)
    return { ...closed, status: "", server }
  } catch {
    if (activated && sdk.current()?.client === activated.client) await sdk.close()
    return { ...closed, status: "原账号已退出，未能安全切换，请手动登录或恢复账号。" }
  }
}
