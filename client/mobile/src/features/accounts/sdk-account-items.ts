import type { AccountListItem } from "@/features/accounts/account-management-model"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"

type Account = SDKSession["account"]

export function accountItems(rows: Account[], activeKey?: string): AccountListItem[] {
  return [...rows]
    .sort((a, b) => Number(b.key === activeKey) - Number(a.key === activeKey))
    .map((account) => {
      const isCurrent = account.key === activeKey
      const name = account.user.nickname.trim() || account.user.name.trim() || "用户"
      const label = account.user.email?.trim() || name
      return {
        accountId: account.key,
        name,
        email: label,
        avatar: account.user.avatar,
        isCurrent,
        status: isCurrent ? "current" : "ready",
        accessibilityLabel: label + (isCurrent ? "，当前账号" : "，可切换"),
        target: { ...sdkAvatarServer(account), userId: account.userId },
      }
    })
}
