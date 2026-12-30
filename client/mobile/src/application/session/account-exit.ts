import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import type { ServerConfig } from "@/core/server-model"
import { needsVerification, serverForAccount } from "./accounts"
import { automaticAccount, disableAutoRestore, endWorkspaceSession, type Preferences } from "./account-recovery"

type Account = SDKSession["account"]
export type ConfirmExit = () => Promise<"cancel" | "logout">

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

export async function exitAccount({
  sdk,
  servers,
  session,
  account,
  confirm,
  signal,
  offline,
  storage,
}: {
  sdk: SDKManager
  servers: ServerConfig[]
  session: SDKSession | null
  account: Account
  confirm: ConfirmExit
  signal: AbortSignal
  offline: () => boolean
  storage: Preferences
}) {
  const current = session?.account.key === account.key
  async function clearAuto() {
    if (current || (await automaticAccount(storage)) === account.key) await disableAutoRestore(storage)
  }
  const active = () => !signal.aborted && sdk.current()?.client === session?.client
  const online = () => !offline() && (!session || !needsVerification(session.client))
  if (!active() || (!current && !serverForAccount(servers, account))) throw Error("account_changed")
  if (!current && (!sdk.logoutSaved || !online())) throw Error("saved_logout_unavailable")
  const action = await confirm()
  if (action !== "logout" || !active()) return
  const selected = current ? sdk.current()?.account : await sdk.getSavedAccount(account.key)
  if (!active() || !matches(selected, account)) throw Error("account_changed")

  if (!current) {
    if (!sdk.logoutSaved || !online()) throw Error("saved_logout_unavailable")
    if (!session) await clearAuto()
    if (!active()) return
    const revoked = await sdk.logoutSaved(account.key, account.lastUsedAt)
    return { status: revoked ? "" : "已移除本机登录，服务端撤销未确认。", closed: false }
  }

  const result = await endWorkspaceSession(sdk, session, true, clearAuto)
  return { status: result.status, closed: true }
}
