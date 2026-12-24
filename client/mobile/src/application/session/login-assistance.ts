import type { AccountDirectory, SDKSession } from "@/adapters/sdk/contracts"
import type { ServerTarget } from "@/core/server-target"
import type { Reauth } from "./account-feedback"
import { savedAccounts, serverForAccount } from "./accounts"

// 只投影原生账号摘要中的公开邮箱，不额外保存密码、验证码或登录记录。
export function reauthHint(servers: ServerTarget[], account: SDKSession["account"]): Reauth | undefined {
  const server = serverForAccount(servers, account)
  if (!server) return
  return { serverId: server.id, url: server.url, email: account.user.email?.trim() ?? "" }
}

export function isExpiredLogin(error: unknown) {
  const code = (error as { code?: string } | null)?.code
  return code === "unauthorized" || code === "auth_expired" || code === "expired_session"
}

export async function recentLoginEmail(directory: Pick<AccountDirectory, "list">, server: ServerTarget) {
  const [latest] = await savedAccounts(directory, server)
  return latest?.user.email?.trim() ?? ""
}
