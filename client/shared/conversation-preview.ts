// 三端共享的会话第二行。只消费 SDK 摘要和已有的展示资料，不读历史、不写会话状态。
type Profile = { name?: string | null; nickname?: string | null }
type Sender = Profile & { id: string; type: string }
type LastMessage = {
  type: string | null
  summary: string
  revoked: boolean
  senderId: string | null
  senderName: string | null
  senderProfile?: Sender
  sender?: unknown
}

type Positions = {
  lastReadSeq?: number
  lastChoiceSeq?: number
  lastMentionedSeq?: number
  mentioned?: boolean
}
type Conversation = Positions & {
  type: string
  lastMessageSummary: string
  lastMessageSender?: Sender | null
}
export type ConversationPreview = {
  alertLabel: "[草稿]" | "[选择]" | "[有人 @ 我]" | null
  description: string
}

const placeholders = new Set(["成员", "用户", "应用", "未知用户", "未知应用", "联系人"])
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
function displayName(id: string, ...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== "string") continue
    const name = value.trim().replace(/\s+/g, " ")
    if (
      name &&
      !placeholders.has(name) &&
      !uuid.test(name) &&
      name.toLowerCase() !== id.toLowerCase()
    )
      return name
  }
  return ""
}

// 不透传原始 sender、资料对象或已撤回的内容。SDK 资料尚未到达时使用消息中的名称。
export function sdkLastMessage(last: LastMessage | null | undefined) {
  if (last?.revoked || last?.type === "revoked")
    return { lastMessageSummary: "该消息已被撤回", lastMessageSender: null }
  const lastMessageSummary = last?.summary || (last?.type === "sticker" ? "[表情]" : "")
  const id = last?.senderId
  const raw = last?.sender as { id?: string; type?: string } | undefined
  if (
    typeof id !== "string" ||
    !id ||
    !lastMessageSummary ||
    last.type === "system_event" ||
    raw?.type === "system" ||
    (raw?.id && raw.id !== id)
  )
    return { lastMessageSummary, lastMessageSender: null }
  const profile = last.senderProfile?.id === id ? last.senderProfile : undefined
  const type = raw?.type ?? profile?.type ?? "user"
  if (type !== "user" && type !== "app") return { lastMessageSummary, lastMessageSender: null }
  const matched = profile?.type === type ? profile : undefined
  const sender = {
    id,
    type,
    nickname: type === "user" ? displayName(id, matched?.nickname) : "",
    name: displayName(id, matched?.name, last.senderName),
  } as const
  return { lastMessageSummary, lastMessageSender: sender }
}

function getConversationUnreadAlertLabel(row: Positions) {
  const read = row.lastReadSeq ?? 0
  const choice = row.lastChoiceSeq ?? 0
  const mention = row.lastMentionedSeq ?? 0
  if (choice > read && choice >= mention) return "[选择]"
  return mention > read || (!mention && row.mentioned) ? "[有人 @ 我]" : null
}

export function draftPreview(raw: unknown) {
  if (!raw || typeof raw !== "object") return ""
  let draft = raw as Record<string, unknown>
  // 发送结果待核对时，不能把可能已发送的正文再当成未发送草稿。
  if (draft.review === "text") draft = draft.following as Record<string, unknown>
  if (typeof draft?.text !== "string") return ""
  let text = draft.text
  if (text.includes("{(@") || text.includes("{{@")) {
    const labels = new Map<string, string>()
    if (Array.isArray(draft.mentions)) {
      for (const item of draft.mentions) {
        if (typeof item?.id === "string" && typeof item.label === "string")
          labels.set(item.targetType + ":" + item.id.toLowerCase(), item.label.trim())
      }
    }
    text = text.replace(
      /\{\(@(user|app)\/([\w-]+)\)\}|\{\{@([\w-]+)\}\}/g,
      (token, kind, target, legacy) => {
        const id = (target || legacy).toLowerCase()
        const type = kind || "user"
        if (id === "all" && type === "user") return "@所有人"
        if (!uuid.test(id)) return token
        return "@" + (labels.get(type + ":" + id) || (type === "app" ? "应用" : "用户"))
      },
    )
  }
  return singleLineDraft(text)
}

function singleLineDraft(text: string) {
  const line = text.trim().replace(/\s+/g, " ")
  if (line.length <= 100) return line
  const chars = Array.from(line)
  return chars.length > 100 ? chars.slice(0, 100).join("") + "…" : line
}

export function draftOverlay(
  selected: boolean | undefined,
  draftText?: string,
): ConversationPreview | undefined {
  if (selected || !draftText) return
  const description = singleLineDraft(draftText)
  if (description) return { alertLabel: "[草稿]", description }
}

export function conversationPreview(
  row: Conversation,
  currentUserId: string,
  {
    selected,
    draftText,
    profile,
  }: { selected?: boolean; draftText?: string; profile?: Profile } = {},
): ConversationPreview {
  const draft = draftOverlay(selected, draftText)
  if (draft) return draft
  const alertLabel = selected ? null : getConversationUnreadAlertLabel(row)
  let summary = row.lastMessageSummary.trim().replace(/\s+/g, " ")
  if (!summary) return { alertLabel, description: "暂无消息" }
  // 只移除摘要开头的类型标记，不能误删昵称或消息中间的文字。
  if (alertLabel === "[选择]") summary = summary.replace(/^\[选择\]\s*/, "")
  const sender = row.lastMessageSender
  if (
    (row.type !== "group" && row.type !== "topic") ||
    !sender?.id ||
    (sender.type !== "user" && sender.type !== "app") ||
    (sender.type === "user" && sender.id.toLowerCase() === currentUserId.toLowerCase())
  )
    return { alertLabel, description: summary }
  const name = displayName(
    sender.id,
    sender.type === "user" && profile?.nickname,
    profile?.name,
    sender.type === "user" && sender.nickname,
    sender.name,
  )
  return { alertLabel, description: name ? name + "：" + summary : summary }
}
