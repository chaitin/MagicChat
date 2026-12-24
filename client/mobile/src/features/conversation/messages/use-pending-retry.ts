import { useRef, type RefObject } from "react"
import type { SDKClient } from "@/adapters/sdk/contracts"
import type { PendingMessage } from "../history/history"
import { useXGUIToast } from "@/xgui"

// 只重试同一条已失败的本地任务。不能把未确认的发送变成新消息。
export function usePendingRetry(
  api: Pick<SDKClient["messages"], "retry">,
  outbox: PendingMessage[],
  writable: boolean,
  live: RefObject<boolean>,
) {
  const retrying = useRef(new Set<number>())
  const toast = useXGUIToast()
  return async function retry(clientMessageId: string) {
    const row = outbox.find((item) => item.message.clientMessageId === clientMessageId)
    if (!live.current || !writable || !row || row.status !== "failed" || retrying.current.has(row.localId))
      return
    retrying.current.add(row.localId)
    try {
      await api.retry(row.localId)
    } catch {
      if (live.current) toast.show({ type: "error", modal: false, message: "重试未完成，请检查原消息状态。" })
    } finally {
      retrying.current.delete(row.localId)
    }
  }
}
