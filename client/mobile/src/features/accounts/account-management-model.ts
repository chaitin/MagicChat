export type AccountListItem = {
  accountId: string
  accessibilityLabel: string
  avatar: string
  email: string
  isCurrent: boolean
  name: string
  status: "current" | "ready" | "reauth-required"
  target: { id: string; url: string; userId: string }
}

export function parseServerManagementMode(mode: string | undefined) {
  return mode === "add-account" ? "add-account" as const : mode === "manage" ? "manage" as const : "default" as const
}
