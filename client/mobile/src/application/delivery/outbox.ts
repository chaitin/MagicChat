import type { SDKSession } from "@/adapters/sdk/contracts"

// SDK 最多列出 500 条；未列全时不能根据“没找到”推断一条消息没有被受理。
export async function pendingSummary(
  messages: Pick<SDKSession["client"]["messages"], "pending">,
  conversationId?: string,
) {
  const rows = await messages.pending()
  const relevant = conversationId ? rows.filter((row) => row.conversationId === conversationId) : rows
  const failed = relevant.filter((row) => row.sendStatus === "failed").length
  return { failed, waiting: relevant.length - failed, limited: rows.length >= 500 }
}

export function queueDescription(value: Awaited<ReturnType<typeof pendingSummary>>) {
  return (
    (value.limited ? "仅核对前 500 条，" : "") +
    "等待发送 " +
    value.waiting +
    " 条，失败 " +
    value.failed +
    " 条。"
  )
}
