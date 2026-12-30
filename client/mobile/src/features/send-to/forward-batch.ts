import type { ClientMessage } from "@/core/models"
import type { SDKSession, ForwardRequest } from "@/adapters/sdk/contracts"

type ForwardAPI = Pick<SDKSession["client"]["messages"], "forward">
export type ForwardMode = ForwardRequest["mode"]

// 气泡按新到旧排列，批次按原消息序号发送，不能采用用户勾选顺序。
export function forwardableIds(rows: ClientMessage[], conversationId: string) {
  return new Set(
    rows
      .filter(
        (row) =>
          row.conversationId === conversationId &&
          row.seq > 0 &&
          !row.virtualType &&
          row.sender.type !== "system" &&
          row.body.type !== "system_event" &&
          row.body.type !== "unsupported" &&
          row.body.type !== "revoked" &&
          !row.revokedAt,
      )
      .sort((a, b) => a.seq - b.seq)
      .map((row) => row.id),
  )
}

// 一个选择页的一次提交只使用一个转发键。请求超时不改变待确认集合，成功但待同步也视为已发送。
export function createForwardBatch(
  api: ForwardAPI,
  sourceConversationId: string,
  messageIds: readonly string[],
  targets: string[],
  clientForwardId: string,
  mode: ForwardMode = "separate",
) {
  const messages = [...new Set(messageIds)]
  if (!messages.length || messages.length > 50 || (mode === "merged" && messages.length < 2))
    throw Error("invalid_forward")
  const all = [...new Set(targets)]
  if (!all.length || all.length > 20) throw Error("invalid_forward")
  let remaining = all
  let running = false
  let pendingSync = false
  function status() {
    return { sent: all.length - remaining.length, remaining: [...remaining], pendingSync }
  }
  return {
    status,
    async submit() {
      if (running || !remaining.length) return
      running = true
      try {
        const receipt = await api.forward({
          clientForwardId,
          sourceConversationId,
          messageIds: [...messages],
          targetConversationIds: [...remaining],
          mode,
        })
        if (receipt.clientForwardId !== clientForwardId) throw Error("bad_response")
        const sent = new Set<string>()
        for (const result of receipt.results) {
          if (result.status !== "sent" || !remaining.includes(result.conversationId)) continue
          sent.add(result.conversationId)
          if (result.syncPending) pendingSync = true
        }
        remaining = remaining.filter((id) => !sent.has(id))
      } finally {
        running = false
      }
    },
  }
}
