import { DatabaseSync } from "node:sqlite"
import type { DesktopContactDirectory, DesktopConversation } from "../../shared/account-data"
import type { AvatarCacheRecord } from "./avatar-types"
import { CacheRepository, type StoredMediaCache } from "./database/cache-repository"
import {
  ContactRepository,
  type StoredContactApp,
  type StoredContactGroup,
  type StoredContactUser,
} from "./database/contact-repository"
import { ConversationRepository, type StoredConversation } from "./database/conversation-repository"
import { initializeAccountSchema } from "./database/account-schema"
import { MessageRepository, type StoredMessage } from "./database/message-repository"
import { SearchRepository } from "./database/search-repository"

export type { StoredConversation } from "./database/conversation-repository"
export type { StoredMessage } from "./database/message-repository"
export type {
  StoredContactApp,
  StoredContactGroup,
  StoredContactUser,
} from "./database/contact-repository"
export type { StoredMediaCache } from "./database/cache-repository"

export class AccountDatabase {
  private readonly database: DatabaseSync
  private readonly cache: CacheRepository
  private readonly contacts: ContactRepository
  private readonly conversations: ConversationRepository
  private readonly messages: MessageRepository
  private readonly search: SearchRepository
  private closed = false

  constructor(filePath: string) {
    this.database = new DatabaseSync(filePath)
    initializeAccountSchema(this.database)
    this.cache = new CacheRepository(this.database)
    this.contacts = new ContactRepository(this.database)
    this.conversations = new ConversationRepository(this.database)
    this.messages = new MessageRepository(this.database)
    this.search = new SearchRepository(this.database)
  }

  hasConversationSnapshot() {
    return Boolean(this.database.prepare("SELECT 1 FROM metadata WHERE key = ?").get("conversation_snapshot")) ||
      Boolean(this.database.prepare("SELECT 1 FROM conversations WHERE current = 1 LIMIT 1").get())
  }

  markConversationSnapshotLoaded() {
    this.database.prepare("INSERT OR REPLACE INTO metadata(key, value) VALUES (?, '1')").run("conversation_snapshot")
  }

  upsertCurrentConversations(conversations: StoredConversation[]) {
    this.conversations.upsertCurrent(conversations)
  }

  upsertViewedTopic(conversation: StoredConversation) {
    this.conversations.upsertViewed(conversation)
  }

  hasCurrentConversation(conversationId: string) {
    return this.conversations.hasCurrent(conversationId)
  }

  touchConversationActivity(conversationId: string, createdAt: string) {
    this.conversations.touchActivity(conversationId, createdAt)
  }

  applyConversationMessageSeq(conversationId: string, seq: number, isMine: boolean) {
    this.conversations.applyMessageSeq(conversationId, seq, isMine)
  }

  applyConversationReadSeq(conversationId: string, seq: number) {
    return this.conversations.applyReadSeq(conversationId, seq)
  }

  queueConversationRead(conversationId: string, seq: number) {
    this.conversations.queueReadSeq(conversationId, seq)
  }

  listPendingConversationReads() {
    return this.conversations.pendingReads()
  }

  acknowledgeConversationRead(conversationId: string, seq: number) {
    this.conversations.acknowledgeReadSeq(conversationId, seq)
  }

  applyConversationMentionSeq(conversationId: string, seq: number) {
    return this.conversations.applyMentionSeq(conversationId, seq)
  }

  getConversationReadSeq(conversationId: string) {
    return this.conversations.getReadSeq(conversationId)
  }

  isConversationMuted(conversationId: string) {
    return this.conversations.isMuted(conversationId)
  }

  setConversationPinned(conversationId: string, pinned: boolean) {
    return this.conversations.setPinned(conversationId, pinned)
  }

  setConversationMuted(conversationId: string, muted: boolean) {
    return this.conversations.setMuted(conversationId, muted)
  }

  removeCurrentConversation(conversationId: string) {
    this.conversations.removeCurrent(conversationId)
  }

  listConversations(selectedConversationId: string | null = null): DesktopConversation[] {
    return this.conversations.list(new Date(), selectedConversationId)
  }

  listLocalTopics(parentId: string, offset: number, keyword = "") {
    return this.conversations.listTopics(parentId, offset, keyword)
  }

  listLocalAttachments(conversationId: string, offset: number, keyword = "") {
    return this.messages.listAttachments(conversationId, offset, keyword)
  }

  upsertMessages(...args: Parameters<MessageRepository["upsertMessages"]>) {
    return this.messages.upsertMessages(...args)
  }

  getMessageSyncSeq(conversationId: string): number {
    const row = this.database
      .prepare("SELECT value FROM metadata WHERE key = ?")
      .get(`message_sync:${conversationId}`) as { value: string } | undefined
    const seq = Number(row?.value)
    return Number.isSafeInteger(seq) && seq > 0 ? seq : 0
  }

  getMessageEventSeq(conversationId: string): number {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(`message_events:${conversationId}`) as { value: string } | undefined
    return Number(row?.value) || 0
  }

  listMeetingCardConversationIds(): string[] {
    return (this.database.prepare("SELECT DISTINCT conversation_id FROM messages WHERE body_type='card' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.rtc.session_id') END IS NOT NULL").all() as { conversation_id: string }[]).map((row) => row.conversation_id)
  }

  commitMessageUpdates(conversationId: string, messages: StoredMessage[], removedSeqs: number[], eventSeq: number) {
    this.messages.upsertMessages(messages, { conversationId, removedSeqs, eventSeq, existingOnly: true })
  }

  commitSyncedMessages(conversationId: string, messages: StoredMessage[], seq: number) {
    this.messages.upsertMessages(messages, { conversationId, seq })
  }

  hasMessage(conversationId: string, id: string) {
    return this.messages.hasMessage(conversationId, id)
  }

  createOptimisticMessage(...args: Parameters<MessageRepository["createOptimisticMessage"]>) {
    return this.messages.createOptimisticMessage(...args)
  }

  createOptimisticFileMessage(
    ...args: Parameters<MessageRepository["createOptimisticFileMessage"]>
  ) {
    return this.messages.createOptimisticFileMessage(...args)
  }

  createOptimisticImageMessage(
    ...args: Parameters<MessageRepository["createOptimisticImageMessage"]>
  ) {
    return this.messages.createOptimisticImageMessage(...args)
  }

  createOptimisticVideoMessage(
    ...args: Parameters<MessageRepository["createOptimisticVideoMessage"]>
  ) {
    return this.messages.createOptimisticVideoMessage(...args)
  }

  setOutgoingMessageStatus(...args: Parameters<MessageRepository["setOutgoingMessageStatus"]>) {
    return this.messages.setOutgoingMessageStatus(...args)
  }

  getOutgoingMessage(...args: Parameters<MessageRepository["getOutgoingMessage"]>) {
    return this.messages.getOutgoingMessage(...args)
  }

  getOutgoingMedia(...args: Parameters<MessageRepository["getOutgoingMedia"]>) {
    return this.messages.getOutgoingMedia(...args)
  }

  failPendingMessages(...args: Parameters<MessageRepository["failPendingMessages"]>) {
    return this.messages.failPendingMessages(...args)
  }

  updateMessageReactions(...args: Parameters<MessageRepository["updateMessageReactions"]>) {
    return this.messages.updateMessageReactions(...args)
  }

  getMessageSeq(...args: Parameters<MessageRepository["getMessageSeq"]>) {
    return this.messages.getMessageSeq(...args)
  }

  getAttachmentMessageSeq(...args: Parameters<MessageRepository["getAttachmentMessageSeq"]>) {
    return this.messages.getAttachmentMessageSeq(...args)
  }

  hasMessagesBefore(...args: Parameters<MessageRepository["hasMessagesBefore"]>) {
    return this.messages.hasMessagesBefore(...args)
  }

  hasMessagesAfter(...args: Parameters<MessageRepository["hasMessagesAfter"]>) {
    return this.messages.hasMessagesAfter(...args)
  }

  listMessages(...args: Parameters<MessageRepository["listMessages"]>) {
    return this.messages.listMessages(...args)
  }

  updateMessageChoice(...args: Parameters<MessageRepository["updateMessageChoice"]>) {
    return this.messages.updateMessageChoice(...args)
  }

  setMessageTopic(...args: Parameters<MessageRepository["setMessageTopic"]>) {
    return this.messages.setMessageTopic(...args)
  }

  updateMessageTopicRecentReplies(
    ...args: Parameters<MessageRepository["updateMessageTopicRecentReplies"]>
  ) {
    return this.messages.updateMessageTopicRecentReplies(...args)
  }

  searchContacts(...args: Parameters<SearchRepository["searchContacts"]>) {
    return this.search.searchContacts(...args)
  }

  searchApps(...args: Parameters<SearchRepository["searchApps"]>) {
    return this.search.searchApps(...args)
  }

  searchGroups(...args: Parameters<SearchRepository["searchGroups"]>) {
    return this.search.searchGroups(...args)
  }

  searchMessages(...args: Parameters<SearchRepository["searchMessages"]>) {
    return this.search.searchMessages(...args)
  }

  replaceContacts(input: {
    mode: "organization" | "friends"
    users: StoredContactUser[]
    groups: StoredContactGroup[]
    apps: StoredContactApp[]
  }) {
    this.contacts.replace(input)
  }

  mergeContacts(...args: Parameters<ContactRepository["merge"]>) {
    this.contacts.merge(...args)
  }

  applyConversationEntity(...args: Parameters<ConversationRepository["applyEntity"]>) {
    return this.conversations.applyEntity(...args)
  }

  getGroupProfileSyncStates(ids: string[]) {
    const wanted = new Set(ids)
    const rows = this.database.prepare(`SELECT s.group_id, s.last_success_at, c.payload_json
      FROM group_profile_sync_state s LEFT JOIN conversations c ON c.id=s.group_id AND c.current=1`).all() as
      { group_id: string; last_success_at: number; payload_json: string | null }[]
    return rows.filter((row) => wanted.has(row.group_id)).map((row) => {
      let hasSnapshot = false
      try {
        const payload = row.payload_json ? JSON.parse(row.payload_json) : null
        hasSnapshot = payload?.type === "group" && Array.isArray(payload.members)
      } catch { /* Missing snapshots cannot extend the synchronization cache. */ }
      return { id: row.group_id, syncedAt: row.last_success_at, hasSnapshot }
    })
  }

  markGroupProfilesSynced(ids: string[], at: number) {
    const write = this.database.prepare(`INSERT OR REPLACE INTO group_profile_sync_state (group_id,last_success_at)
      SELECT id,? FROM conversations WHERE id=? AND type='group' AND current=1`)
    for (const id of ids) write.run(at, id)
  }

  invalidateGroupProfiles(ids: string[]) {
    const remove = this.database.prepare("DELETE FROM group_profile_sync_state WHERE group_id=?")
    for (const id of ids) remove.run(id)
  }

  relatedConversationIds(id: string) {
    return this.conversations.relatedIds(id)
  }

  removeConversationTree(id: string) {
    const ids = this.conversations.relatedIds(id)
    for (const child of ids) {
      this.conversations.removeCurrent(child)
      this.database.prepare("DELETE FROM metadata WHERE key=?").run(`message_events:${child}`)
      this.database.prepare("DELETE FROM message_update_watermarks WHERE conversation_id=?").run(child)
    }
    return ids
  }

  setContactUserPresence(userId: string, online: boolean) {
    return this.contacts.setUserPresence(userId, online)
  }

  getContacts(): DesktopContactDirectory {
    return this.contacts.getDirectory()
  }

  resolveContactName(type: string, entityId: string): string | undefined {
    return this.contacts.resolveDisplayName(type, entityId)
  }

  getConversationPayload(conversationId: string): unknown {
    return this.conversations.getPayload(conversationId)
  }

  getContactPayload(type: "user" | "group" | "app", entityId: string): unknown {
    return this.contacts.getPayload(type, entityId)
  }

  getAvatarCache(type: string, entityId: string): AvatarCacheRecord | undefined {
    return this.cache.getAvatar(type, entityId)
  }

  getAvatarCacheByResourceKey(resourceKey: string): AvatarCacheRecord | undefined {
    return this.cache.getAvatarByResourceKey(resourceKey)
  }

  upsertAvatarCache(record: AvatarCacheRecord) {
    this.cache.upsertAvatar(record)
  }

  touchAvatarCache(type: string, entityId: string, checkedAt: number) {
    this.cache.touchAvatar(type, entityId, checkedAt)
  }

  deleteAvatarCache(type: string, entityId: string): AvatarCacheRecord | undefined {
    return this.cache.deleteAvatar(type, entityId)
  }

  deleteAvatarCaches(types: string[], entityId: string): AvatarCacheRecord[] {
    return this.cache.deleteAvatars(types, entityId)
  }

  getMediaCache(cacheKey: string): StoredMediaCache | undefined {
    return this.cache.getMedia(cacheKey)
  }

  listMediaCachesByFile(...args: Parameters<CacheRepository["listMediaByFile"]>) {
    return this.cache.listMediaByFile(...args)
  }

  listIncompleteMediaCaches(): StoredMediaCache[] {
    return this.cache.listIncompleteMedia()
  }

  upsertMediaCache(record: StoredMediaCache) {
    this.cache.upsertMedia(record)
  }

  touchMediaCache(cacheKey: string, lastAccessedAt: number) {
    this.cache.touchMedia(cacheKey, lastAccessedAt)
  }

  deleteMediaCache(cacheKey: string) {
    this.cache.deleteMedia(cacheKey)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.database.close()
  }
}
