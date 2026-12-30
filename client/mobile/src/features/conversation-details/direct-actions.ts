import type { UserReportReason } from "@/data/reports/reasons"
import type { SDKClient } from "@/adapters/sdk/contracts"

type Client = SDKClient
export type DirectAPI = Pick<Client, "request"> & { conversations: Pick<Client["conversations"], "get"> }
export type ReportInput = { conversationId: string; reason: UserReportReason; description: string }

// 对端取自此账号的私聊卡，不信任跳转参数，也不把当前选中的服务器当作身份。
export function directActions(
  client: DirectAPI,
  self: string,
  conversationId: string,
  userId: string,
  signal: AbortSignal,
) {
  const path = "/blocked-users/" + encodeURIComponent(userId)
  async function check() {
    if (signal.aborted || !userId || self.toLowerCase() === userId.toLowerCase())
      throw Error("invalid_target")
    const card = await client.conversations.get(conversationId, { refresh: true })
    if (
      signal.aborted ||
      !card ||
      card.id !== conversationId ||
      card.hidden ||
      card.type !== "direct" ||
      card.entityProfile?.type !== "user" ||
      card.entityProfile.id !== userId
    )
      throw Error("invalid_target")
  }
  async function block(value?: boolean) {
    if (value !== undefined) await check()
    if (signal.aborted || !userId || self.toLowerCase() === userId.toLowerCase())
      throw Error("invalid_target")
    const result = await client.request<{ user_id: string; blocked: boolean; blocked_at?: string }>(
      { path, method: value === undefined ? "GET" : value ? "PUT" : "DELETE" },
      { signal },
    )
    if (
      signal.aborted ||
      result?.user_id !== userId ||
      typeof result.blocked !== "boolean" ||
      (result.blocked && !result.blocked_at) ||
      (value !== undefined && value !== result.blocked)
    )
      throw Error("bad_response")
    return result.blocked
  }
  async function report(input: ReportInput) {
    const description = input.description.trim()
    if (
      input.conversationId !== conversationId ||
      !input.reason ||
      !description ||
      Array.from(description).length > 500
    )
      throw Error("invalid_report")
    await check()
    const { report } = await client.request<{
      report?: {
        id: string
        conversation_id: string
        reported_user_id: string
        reason: string
        created_at: string
      }
    }>(
      {
        path: "/conversations/" + encodeURIComponent(conversationId) + "/reports",
        method: "POST",
        body: { reason: input.reason, description },
      },
      { signal },
    )
    if (
      signal.aborted ||
      !report?.id ||
      !report.created_at ||
      report.conversation_id !== conversationId ||
      report.reported_user_id !== userId ||
      report.reason !== input.reason
    )
      throw Error("bad_response")
  }
  return { block, report }
}
