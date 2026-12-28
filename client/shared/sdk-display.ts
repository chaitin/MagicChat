// 只做客户端展示格式转换。旧记录可能只有协议字段；出现撤回或身份冲突时不能放宽限制。
type Row = Record<string, unknown>

export function displayTime(ms: unknown, legacy?: unknown): string | undefined {
  if (typeof ms === "number") {
    const date = new Date(ms)
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
  }
  return typeof legacy === "string" ? legacy : undefined
}

// 旧会话快照可能还没有标准字段。只转换展示单位，不计算已读或未读。
export function conversationActivity(row: Row) {
  const choice = row.lastChoiceSeq ?? row.last_choice_seq
  const mention = row.lastMentionedSeq ?? row.last_mentioned_seq
  return {
    lastChoiceSeq: typeof choice === "number" ? choice : 0,
    lastMentionedSeq: typeof mention === "number" ? mention : 0,
    lastMessageAt: displayTime(row.lastMessageAt, row.last_message_at) ?? null,
  }
}

export function messageReply(row: Row) {
  const reply = row.replyToMessageId ?? row.reply_to_message_id
  return typeof reply === "string" && reply ? reply : undefined
}

export function isRevoked(row: Row) {
  const body = row.body as Row | undefined
  return !!(
    row.revoked ||
    row.revokedAt != null ||
    row.revoked_at != null ||
    body?.type === "revoked"
  )
}

export function messageSender(row: Row) {
  const raw = row.sender as Row | undefined
  const id = row.senderId ?? raw?.id
  const type = row.senderType ?? raw?.type
  if ((raw?.id != null && raw.id !== id) || (raw?.type != null && raw.type !== type)) return
  if (type !== "user" && type !== "app" && type !== "system") return
  if (type !== "system" && (typeof id !== "string" || !id)) return
  return {
    id: typeof id === "string" ? id : "",
    type,
    name: typeof raw?.name === "string" ? raw.name : "",
  } as const
}

export function fromUser(row: Row, userId: string) {
  const sender = messageSender(row)
  return sender?.type === "user" && sender.id === userId
}

// 新旧起点冲突时取更严格的值。无效起点不能让旧行重新可见。
export function historyFloor(row: Row, missing = 1) {
  const current = row.historyVisibleFromSeq
  const legacy = row.history_visible_from_seq
  if (current === undefined && legacy === undefined) return missing
  const valid = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : Infinity
  return Math.max(
    current === undefined ? 0 : valid(current),
    legacy === undefined ? 0 : valid(legacy),
  )
}

// Web 和 Mobile 的展示模型仍复用原有回复、投票、反应及话题解析器；仅在这里对接其输入格式。
export function displayMessage(row: Row) {
  if (
    row.conversationId != null &&
    row.conversation_id != null &&
    row.conversationId !== row.conversation_id
  )
    throw Object.assign(Error("会话不匹配"), { code: "account_mismatch" })
  return {
    ...row,
    conversation_id: row.conversationId ?? row.conversation_id,
    client_message_id: row.clientMessageId ?? row.client_message_id,
    reply_to_message_id: messageReply(row),
    sender: messageSender(row),
    created_at: displayTime(row.createdAt, row.created_at),
    revoked_at: displayTime(row.revokedAt, row.revoked_at),
    revoked: isRevoked(row),
  }
}
