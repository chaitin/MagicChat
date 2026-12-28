import type { SDKClient } from "@/adapters/sdk/contracts"
import { formatMentionTemplateText } from "@/domain/messages/message-mentions"
import type { ConversationListItemModel } from "./conversation-list-model"

export function draftPreview(draft: Record<string, unknown> | null) {
  // 文字送出后可能只剩待核对标记，不能把已受理的消息当成未发送草稿。
  if (draft?.review === "text") draft = draft.following as Record<string, unknown> | null
  if (typeof draft?.text !== "string") return ""
  let text = draft.text
  // 输入框通常保存的是 @显示名；仅对包含协议标记的草稿做转换。
  if (text.includes("{(@")) {
    const labels = new Map<string, string>()
    if (Array.isArray(draft.mentions)) {
      for (const item of draft.mentions) {
        if (typeof item?.id === "string" && typeof item.label === "string") {
          labels.set(item.targetType + ":" + item.id.toLowerCase(), item.label)
        }
      }
    }
    text = formatMentionTemplateText(text, ({ type, id }) => labels.get(type + ":" + id))
  }
  const line = text.trim().replace(/\s+/g, " ")
  if (line.length <= 100) return line
  const chars = Array.from(line)
  return chars.length > 100 ? chars.slice(0, 100).join("") + "…" : line
}

export function withDraftPreviews(
  items: ConversationListItemModel[],
  drafts?: ReadonlyMap<string, string>,
): ConversationListItemModel[] {
  if (!drafts?.size) return items
  return items.map((item) => {
    const draft = drafts.get(item.conversation.id)
    return draft ? { ...item, unreadAlertLabel: "[草稿]", description: draft } : item
  })
}

type DraftSource = Pick<SDKClient, "subscribe"> & { drafts: Pick<SDKClient["drafts"], "list" | "get"> }

// 先订阅再读本地初值。只保留单行预览，不让迟到的列表或旧读取恢复已清空的草稿。
export function watchDraftPreviews(client: DraftSource, publish: (values: ReadonlyMap<string, string>) => void) {
  let live = true
  let previews = new Map<string, string>()
  let changedDuringLoad: Set<string> | undefined = new Set()
  const reads = new Map<string, symbol>()

  async function update(id: string) {
    changedDuringLoad?.add(id)
    const token = Symbol()
    reads.set(id, token)
    const draft = await client.drafts.get(id).catch(() => null)
    if (!live || reads.get(id) !== token) return
    reads.delete(id)
    const text = draftPreview(draft)
    if ((previews.get(id) ?? "") === text) return
    previews = new Map(previews)
    if (text) previews.set(id, text)
    else previews.delete(id)
    publish(previews)
  }

  const stop = client.subscribe(({ name, data }) => {
    if (live && name === "draft.changed") void update(data.conversationId)
  })
  void client.drafts.list().catch(() => ({})).then((drafts) => {
    if (!live) return
    const initial = new Map(previews)
    for (const [id, draft] of Object.entries(drafts)) {
      if (changedDuringLoad?.has(id)) continue
      const text = draftPreview(draft)
      if (text) initial.set(id, text)
    }
    changedDuringLoad = undefined
    if (initial.size !== previews.size) {
      previews = initial
      publish(previews)
    }
  })
  return () => {
    live = false
    stop()
  }
}
