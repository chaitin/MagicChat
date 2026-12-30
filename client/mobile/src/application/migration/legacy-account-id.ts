import { normalizeServerUrl } from "@/core/server-model"

// 仅供旧版索引和历史通知格式解析，不用于 SDK 账号注册或授权。
export function createAccountId(url: string, userId: string): string {
  const normalizedUrl = normalizeServerUrl(url)
  const normalizedUserId = userId.trim()
  if (!normalizedUserId) throw new Error("用户标识不能为空")
  return `account_v2_${utf8Hex(`${normalizedUrl}\n${normalizedUserId}`)}`
}

function utf8Hex(value: string) {
  return Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
