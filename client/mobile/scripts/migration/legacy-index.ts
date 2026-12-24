// 历史演练只解析旧索引元数据，不提供凭据、登录或写入能力。

import { normalizeServerUrl } from "@/core/server-model"
import { createAccountId } from "@/application/migration/legacy-account-id"

export type AccountId = string

export type AccountRecord = {
  id: AccountId
  serverId: string
  url: string
  userId: string
  avatar?: string
  name: string
  email?: string
  lastUsedAt: string
  status?: "ready" | "reauth-required"
}

export type AccountIndexV2 = {
  version: 2
  accounts: AccountRecord[]
  activeAccountId: AccountId | null
  revision: number
  /** Non-sensitive retry journal for credentials deleted after an index commit. */
  pendingCredentialCleanup: AccountId[]
}

const EMPTY_INDEX: AccountIndexV2 = {
  version: 2,
  accounts: [],
  activeAccountId: null,
  revision: 0,
  pendingCredentialCleanup: [],
}

export function createAccountRecord(
  input: Omit<AccountRecord, "id" | "url"> & { url: string },
): AccountRecord {
  const url = normalizeServerUrl(input.url)
  const userId = input.userId.trim()
  return { ...input, id: createAccountId(url, userId), url, userId }
}

export function parseAccountIndex(value: string | null): AccountIndexV2 | null {
  if (!value) return { ...EMPTY_INDEX, accounts: [], pendingCredentialCleanup: [] }
  try {
    const candidate: unknown = JSON.parse(value)
    if (
      !isObject(candidate) ||
      candidate.version !== 2 ||
      !Number.isSafeInteger(candidate.revision) ||
      (candidate.revision as number) < 0 ||
      !Array.isArray(candidate.accounts) ||
      !(candidate.activeAccountId === null || typeof candidate.activeAccountId === "string") ||
      !(candidate.pendingCredentialCleanup === undefined || Array.isArray(candidate.pendingCredentialCleanup))
    )
      return null

    const accounts = candidate.accounts.map(parseAccountRecord)
    if (accounts.some((item) => item === null)) return null
    const records = accounts as AccountRecord[]
    if (new Set(records.map((item) => item.id)).size !== records.length) return null
    const ids = new Set(records.map((item) => item.id))
    if (candidate.activeAccountId !== null && !ids.has(candidate.activeAccountId as string)) return null
    const pending = candidate.pendingCredentialCleanup ?? []
    if (pending.some((item: unknown) => typeof item !== "string" || !/^account_v2_[0-9a-f]+$/.test(item)))
      return null
    return {
      version: 2,
      accounts: records,
      activeAccountId: candidate.activeAccountId as AccountId | null,
      revision: candidate.revision as number,
      pendingCredentialCleanup: [...new Set(pending as AccountId[])],
    }
  } catch {
    return null
  }
}

function parseAccountRecord(value: unknown): AccountRecord | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.serverId !== "string" ||
    typeof value.url !== "string" ||
    typeof value.userId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.lastUsedAt !== "string" ||
    (value.avatar !== undefined && typeof value.avatar !== "string") ||
    (value.email !== undefined && typeof value.email !== "string") ||
    (value.status !== undefined && value.status !== "ready" && value.status !== "reauth-required")
  )
    return null
  try {
    if (
      createAccountId(value.url, value.userId) !== value.id ||
      normalizeServerUrl(value.url) !== value.url ||
      !Number.isFinite(Date.parse(value.lastUsedAt))
    )
      return null
  } catch {
    return null
  }
  return value as AccountRecord
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
