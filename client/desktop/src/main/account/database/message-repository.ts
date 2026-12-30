import type { DatabaseSync } from "node:sqlite"
import type { DesktopLocalAttachment, DesktopMessage } from "../../../shared/account-data"
import { normalizeDesktopMessageDetails } from "../message-normalizer.ts"
import { OutgoingMessageRepository } from "./outgoing-message-repository.ts"
import { preserveMeetingCardBody } from "../../../../../shared/meeting-card-state.ts"
import { normalizeMeetingCard } from "../../../../../shared/meeting-reference.ts"

export type StoredMessage = DesktopMessage & { payload: unknown }

export class MessageRepository {
  private readonly database: DatabaseSync
  private readonly outgoing: OutgoingMessageRepository

  constructor(database: DatabaseSync) {
    this.database = database
    this.outgoing = new OutgoingMessageRepository(database, (messages) =>
      this.upsertMessages(messages),
    )
  }

  hasMessage(conversationId: string, id: string) {
    return Boolean(
      this.database
        .prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND id = ?")
        .get(conversationId, id),
    )
  }

  listAttachments(conversationId: string, offset: number, keyword = "") {
    const nameFilter = keyword
      ? `AND instr(lower(CASE WHEN json_valid(payload_json)
          THEN coalesce(json_extract(payload_json, '$.body.name'), '文件')
          ELSE '文件' END), lower(?)) > 0`
      : ""
    const rows = this.database
      .prepare(
        `
      SELECT id, created_at, payload_json FROM messages
      WHERE conversation_id = ? AND body_type = 'file' AND seq > 0
        AND delivery_status = '' ${nameFilter}
      ORDER BY seq DESC, created_at DESC, id DESC LIMIT 51 OFFSET ?
    `,
      )
      .all(...(keyword ? [conversationId, keyword, offset] : [conversationId, offset])) as Array<
      Record<string, unknown>
    >
    const items: DesktopLocalAttachment[] = []
    for (const row of rows.slice(0, 50)) {
      const body = normalizeDesktopMessageDetails(parsePayload(row)).body
      if (body.type === "file" && body.fileId) {
        items.push({ id: String(row.id), createdAt: String(row.created_at), body })
      }
    }
    return { items, nextOffset: rows.length > 50 ? offset + 50 : null }
  }

  upsertMessages(messages: StoredMessage[], sync?: { conversationId: string; seq?: number; eventSeq?: number; removedSeqs?: number[]; existingOnly?: boolean }) {
    const statement = this.database.prepare(`
      INSERT INTO messages (
        conversation_id, id, seq, created_at, sender_id, sender_type, sender_name,
        body_type, content, client_message_id, delivery_status, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, id) DO UPDATE SET
        seq = excluded.seq,
        created_at = excluded.created_at,
        sender_id = excluded.sender_id,
        sender_type = excluded.sender_type,
        sender_name = excluded.sender_name,
        body_type = excluded.body_type,
        content = excluded.content,
        client_message_id = excluded.client_message_id,
        delivery_status = excluded.delivery_status,
        payload_json = excluded.payload_json
    `)
    this.transaction(() => {
      for (const seq of sync?.removedSeqs ?? []) {
        this.database.prepare("DELETE FROM messages WHERE conversation_id=? AND seq=?").run(sync!.conversationId, seq)
        this.database.prepare("DELETE FROM message_update_watermarks WHERE conversation_id=? AND seq=?").run(sync!.conversationId, seq)
      }
      const read = this.database.prepare("SELECT payload_json, body_type, content FROM messages WHERE conversation_id=? AND id=?")
      const readWatermark = this.database.prepare("SELECT payload_json, body_type, content FROM message_update_watermarks WHERE conversation_id=? AND id=?")
      const writeWatermark = this.database.prepare(`
        INSERT INTO message_update_watermarks(conversation_id,id,seq,body_type,content,payload_json)
        VALUES(?,?,?,?,?,?) ON CONFLICT(conversation_id,id) DO UPDATE SET
          seq=excluded.seq,body_type=excluded.body_type,content=excluded.content,payload_json=excluded.payload_json
      `)
      for (const incoming of messages) {
        let message = incoming
        const row = (sync?.existingOnly || message.bodyType === "card" ? read.get(message.conversationId, message.id) : undefined) as Record<string, unknown> | undefined
        const watermark = readWatermark.get(message.conversationId, message.id) as Record<string, unknown> | undefined
        for (const source of [row, watermark]) {
          const previous = parsePayload(source) as { body?: unknown; revoked_at?: unknown } | undefined
          const payload = message.payload as { body?: unknown; revoked_at?: unknown } | undefined
          if (previous?.revoked_at && !payload?.revoked_at) {
            message = { ...message, bodyType: String(source!.body_type), content: String(source!.content), payload: previous }
          } else if (!payload?.revoked_at && preserveMeetingCardBody(previous?.body, payload?.body)) {
            message = { ...message, bodyType: String(source!.body_type), content: String(source!.content),
              payload: { ...payload, body: previous!.body } }
          }
        }
        // Retain replayed versions independently of continuous history, in the cursor transaction.
        const payload = message.payload as { body?: unknown } | undefined
        if (watermark || (sync?.existingOnly && normalizeMeetingCard(payload?.body))) {
          writeWatermark.run(message.conversationId, message.id, message.seq, message.bodyType, message.content, JSON.stringify(message.payload))
        }
        if (sync?.existingOnly && !row) continue
        if (message.clientMessageId && !message.deliveryStatus) {
          this.database
            .prepare(
              `DELETE FROM messages
               WHERE conversation_id = ? AND client_message_id = ? AND id <> ?`,
            )
            .run(message.conversationId, message.clientMessageId, message.id)
        }
        statement.run(
          message.conversationId,
          message.id,
          message.seq,
          message.createdAt,
          message.senderId,
          message.senderType,
          message.senderName,
          message.bodyType,
          message.content,
          message.clientMessageId,
          message.deliveryStatus ?? "",
          JSON.stringify(message.payload),
        )
      }
      if (sync && (sync.seq ?? 0) > 0) {
        this.database
          .prepare(
            "INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)",
          )
          .run(`message_sync:${sync.conversationId}`, String(sync.seq))
      }
      if (sync?.eventSeq !== undefined) {
        this.database.prepare("INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=CAST(MAX(CAST(value AS INTEGER),CAST(excluded.value AS INTEGER)) AS TEXT)")
          .run(`message_events:${sync.conversationId}`, String(sync.eventSeq))
      }
    })
  }

  createOptimisticMessage(
    ...args: Parameters<OutgoingMessageRepository["createOptimisticMessage"]>
  ) {
    return this.outgoing.createOptimisticMessage(...args)
  }

  createOptimisticFileMessage(
    ...args: Parameters<OutgoingMessageRepository["createOptimisticFileMessage"]>
  ) {
    return this.outgoing.createOptimisticFileMessage(...args)
  }

  createOptimisticImageMessage(
    ...args: Parameters<OutgoingMessageRepository["createOptimisticImageMessage"]>
  ) {
    return this.outgoing.createOptimisticImageMessage(...args)
  }

  createOptimisticVideoMessage(
    ...args: Parameters<OutgoingMessageRepository["createOptimisticVideoMessage"]>
  ) {
    return this.outgoing.createOptimisticVideoMessage(...args)
  }

  setOutgoingMessageStatus(
    ...args: Parameters<OutgoingMessageRepository["setOutgoingMessageStatus"]>
  ) {
    return this.outgoing.setOutgoingMessageStatus(...args)
  }

  getOutgoingMessage(...args: Parameters<OutgoingMessageRepository["getOutgoingMessage"]>) {
    return this.outgoing.getOutgoingMessage(...args)
  }

  getOutgoingMedia(...args: Parameters<OutgoingMessageRepository["getOutgoingMedia"]>) {
    return this.outgoing.getOutgoingMedia(...args)
  }

  failPendingMessages() {
    this.outgoing.failPendingMessages()
  }

  updateMessageReactions(
    conversationId: string,
    messageId: string,
    reactionVersion: number,
    reactions: unknown[],
  ) {
    const row = this.database
      .prepare("SELECT payload_json FROM messages WHERE conversation_id = ? AND id = ?")
      .get(conversationId, messageId) as Record<string, unknown> | undefined
    const payload = parsePayload(row)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
    const updated = {
      ...(payload as Record<string, unknown>),
      reaction_version: reactionVersion,
      reactions,
    }
    return (
      this.database
        .prepare("UPDATE messages SET payload_json = ? WHERE conversation_id = ? AND id = ?")
        .run(JSON.stringify(updated), conversationId, messageId).changes === 1
    )
  }

  getMessageSeq(conversationId: string, messageId: string): number | null {
    const row = this.database
      .prepare("SELECT seq FROM messages WHERE conversation_id = ? AND id = ? AND seq > 0")
      .get(conversationId, messageId) as { seq: number } | undefined
    return row?.seq ?? null
  }

  getAttachmentMessageSeq(conversationId: string, messageId: string): number | null {
    const row = this.database
      .prepare(
        "SELECT seq FROM messages WHERE conversation_id = ? AND id = ? AND body_type = 'file' AND seq > 0",
      )
      .get(conversationId, messageId) as { seq: number } | undefined
    return row?.seq ?? null
  }

  hasMessagesBefore(conversationId: string, seq: number) {
    return Boolean(
      this.database
        .prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND seq > 0 AND seq < ? LIMIT 1")
        .get(conversationId, seq),
    )
  }

  hasMessagesAfter(conversationId: string, seq: number) {
    return Boolean(
      this.database
        .prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND seq > ? LIMIT 1")
        .get(conversationId, seq),
    )
  }

  listMessages(
    conversationId: string,
    currentUserId: string,
    latestLimit?: number,
    beforeSeq?: number,
    afterSeq?: number,
    delivery?: "confirmed" | "pending",
  ): DesktopMessage[] {
    const limit =
      Number.isSafeInteger(latestLimit) && Number(latestLimit) > 0 ? latestLimit : undefined
    const before = Number.isSafeInteger(beforeSeq) && Number(beforeSeq) > 0 ? beforeSeq : undefined
    const after = Number.isSafeInteger(afterSeq) && Number(afterSeq) > 0 ? afterSeq : undefined
    const deliveryFilter =
      delivery === "confirmed"
        ? "AND messages.delivery_status = ''"
        : delivery === "pending"
          ? "AND messages.delivery_status IN ('sending', 'failed')"
          : ""
    const parameters: Array<string | number> = [conversationId]
    if (before !== undefined) parameters.push(before)
    if (after !== undefined) parameters.push(after)
    if (limit !== undefined) {
      parameters.push(conversationId)
      if (before !== undefined) parameters.push(before)
      if (after !== undefined) parameters.push(after)
      parameters.push(limit)
    }
    const rows = this.database
      .prepare(
        `SELECT messages.id, messages.conversation_id, messages.seq, messages.created_at,
                messages.sender_id, messages.sender_type,
                COALESCE(
                  NULLIF(messages.sender_name, ''),
                  NULLIF(contact_users.nickname, ''),
                  contact_users.name,
                  contact_apps.name,
                  ''
                ) AS sender_name,
                messages.body_type, messages.content, messages.client_message_id,
                messages.delivery_status, messages.payload_json
         FROM messages
         LEFT JOIN contact_users
           ON messages.sender_type = 'user' AND contact_users.id = messages.sender_id
         LEFT JOIN contact_apps
           ON messages.sender_type = 'app' AND contact_apps.id = messages.sender_id
         WHERE messages.conversation_id = ?
           ${deliveryFilter}
           ${before !== undefined ? "AND messages.seq < ?" : ""}
           ${after !== undefined ? "AND messages.seq > ?" : ""}
           ${
             limit !== undefined
               ? `AND messages.id IN (
                    SELECT id FROM messages
                    WHERE conversation_id = ?
                    ${deliveryFilter}
                    ${before !== undefined ? "AND seq < ?" : ""}
                    ${after !== undefined ? "AND seq > ?" : ""}
                    ORDER BY seq ${after !== undefined ? "ASC" : "DESC"}, created_at ${after !== undefined ? "ASC" : "DESC"}, id ${after !== undefined ? "ASC" : "DESC"}
                    LIMIT ?
                  )`
               : ""
           }
         ORDER BY messages.seq ASC, messages.created_at ASC, messages.id ASC`,
      )
      .all(...parameters) as Array<Record<string, unknown>>
    return rows.map((row) => {
      const details = normalizeDesktopMessageDetails(parsePayload(row))
      return {
        id: String(row.id),
        conversationId: String(row.conversation_id),
        seq: Number(row.seq),
        createdAt: String(row.created_at),
        senderId: String(row.sender_id),
        senderType: String(row.sender_type),
        senderName: String(row.sender_name) || messageSenderNameFromPayload(row.payload_json),
        isMine: row.sender_id === currentUserId && row.sender_type === "user",
        bodyType: details.body.type,
        content: String(row.content),
        clientMessageId: String(row.client_message_id),
        deliveryStatus:
          row.delivery_status === "sending" || row.delivery_status === "failed"
            ? row.delivery_status
            : undefined,
        ...details,
      }
    })
  }

  setMessageTopic(
    conversationId: string,
    messageId: string,
    topic: { conversationId: string; archived: boolean },
  ) {
    const row = this.database
      .prepare("SELECT payload_json FROM messages WHERE conversation_id = ? AND id = ? LIMIT 1")
      .get(conversationId, messageId) as Record<string, unknown> | undefined
    const payload = parsePayload(row)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
    const result = this.database
      .prepare("UPDATE messages SET payload_json = ? WHERE conversation_id = ? AND id = ?")
      .run(
        JSON.stringify({
          ...payload,
          topic: {
            conversation_id: topic.conversationId,
            archived: topic.archived,
            recent_replies: [],
          },
        }),
        conversationId,
        messageId,
      )
    return result.changes > 0
  }

  updateMessageTopicRecentReplies(
    conversationId: string,
    messageId: string,
    recentReplies: unknown[],
  ) {
    const row = this.database
      .prepare("SELECT payload_json FROM messages WHERE conversation_id = ? AND id = ? LIMIT 1")
      .get(conversationId, messageId) as Record<string, unknown> | undefined
    const payload = parsePayload(row)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
    const topic = (payload as Record<string, unknown>).topic
    if (!topic || typeof topic !== "object" || Array.isArray(topic)) return false
    const result = this.database
      .prepare("UPDATE messages SET payload_json = ? WHERE conversation_id = ? AND id = ?")
      .run(
        JSON.stringify({
          ...payload,
          topic: { ...topic, recent_replies: recentReplies },
        }),
        conversationId,
        messageId,
      )
    return result.changes > 0
  }

  updateMessageChoice(conversationId: string, messageId: string, choice: unknown) {
    const row = this.database
      .prepare("SELECT payload_json FROM messages WHERE conversation_id = ? AND id = ? LIMIT 1")
      .get(conversationId, messageId) as Record<string, unknown> | undefined
    const payload = parsePayload(row)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
    const result = this.database
      .prepare("UPDATE messages SET payload_json = ? WHERE conversation_id = ? AND id = ?")
      .run(JSON.stringify({ ...payload, choice }), conversationId, messageId)
    return result.changes > 0
  }

  private transaction(operation: () => void) {
    this.database.exec("BEGIN IMMEDIATE")
    try {
      operation()
      this.database.exec("COMMIT")
    } catch (error) {
      this.database.exec("ROLLBACK")
      throw error
    }
  }
}

function parsePayload(row: Record<string, unknown> | undefined): unknown {
  if (typeof row?.payload_json !== "string") return undefined
  try {
    return JSON.parse(row.payload_json)
  } catch {
    return undefined
  }
}

function messageSenderNameFromPayload(value: unknown) {
  if (typeof value !== "string") return ""
  try {
    const payload: unknown = JSON.parse(value)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return ""
    const sender = (payload as Record<string, unknown>).sender
    if (!sender || typeof sender !== "object" || Array.isArray(sender)) return ""
    const record = sender as Record<string, unknown>
    if (typeof record.nickname === "string" && record.nickname) return record.nickname
    return typeof record.name === "string" ? record.name : ""
  } catch {
    return ""
  }
}
