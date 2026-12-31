import type { SDKClient } from "@/adapters/sdk/contracts"
import { draftOverlay } from "../../../../shared/conversation-preview"
import { observeDraftPreviews } from "../../../../shared/draft-previews"
import type { ConversationListItemModel } from "./conversation-list-model"

export { draftPreview } from "../../../../shared/conversation-preview"

export function withDraftPreviews(
  items: ConversationListItemModel[],
  drafts?: ReadonlyMap<string, string>,
  selectedId?: string,
): ConversationListItemModel[] {
  if (!drafts?.size) return items
  return items.map((item) => {
    const id = item.conversation.id
    const preview = draftOverlay(id === selectedId, drafts.get(id))
    return preview
      ? { ...item, unreadAlertLabel: preview.alertLabel, description: preview.description }
      : item
  })
}

type DraftSource = Pick<SDKClient, "subscribe"> & { drafts: Pick<SDKClient["drafts"], "list" | "get"> }

// 先订阅再读本地初值。只保留单行预览，不让迟到的列表或旧读取恢复已清空的草稿。
export function watchDraftPreviews(client: DraftSource, publish: (values: ReadonlyMap<string, string>) => void) {
  const observer = observeDraftPreviews(client.drafts, publish)
  const stop = client.subscribe(({ name, data }) => {
    if (name === "draft.changed") void observer.update(data.conversationId)
  })
  return () => {
    observer.close()
    stop()
  }
}
