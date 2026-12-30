import { randomUUID } from "node:crypto"
import { replayMessageUpdates } from "../../../../shared/message-update-replay.ts"
import { AUTO_MESSAGE_PAGE_SIZE, MAX_AUTO_MESSAGES_PER_CONVERSATION, createMessageSyncBudget, runAutomaticMessageJobs, selectAutomaticConversations, type MessageSyncDecision } from "../../../../shared/message-sync-budget.ts"
import type {
  DesktopConversation,
  DesktopMessage,
  DesktopMessagePage,
  DesktopMessageReactionUser,
  ForwardMessagesInput,
  ForwardMessagesResult,
  ManageGroupInput,
  MessageReactionUsersInput,
  MessageSendFailure,
  SendRichMessageInput,
  SetMessageReactionInput,
  SubmitChoiceResponseInput,
} from "../../shared/account-data"
import { AuthFailure, isRecord } from "../../shared/auth"
import { isValidAvatarUpload } from "../message-files/selection-policy"
import { AccountDatabase, type StoredConversation, type StoredMessage } from "./account-database"
import { AuthenticatedClient } from "./authenticated-client"
import { retryNetworkAction } from "./retry"
import type { AvatarDescriptor } from "./avatar-types"
import {
  avatarDescriptorFromConversationPayload,
  conversationIdFromEvent,
  parseConversation,
  parseConversationBooleanEvent,
  parseMessage,
  requiredString,
} from "./conversation-parser"
import { normalizeDesktopMessageChoiceState } from "./message-normalizer"
import { topicOpenMode } from "./conversation-topic"
import {
  contiguousMessageSuffix,
  isCompleteLocalPage,
  mergeLocalMessageWindows,
  MESSAGE_PAGE_SIZE,
} from "../../shared/message-window"
import { normalizeOutgoingRichMessageBody } from "./rich-message-input"
import { OutgoingMessageService } from "./outgoing-message-service"
import { ConversationReadSync } from "./conversation-read-sync"
import { normalizeForwardResponse, validateForwardRequest } from "./forward-request"
export class ConversationManager {
  private readonly outgoingMessages: OutgoingMessageService
  private readonly readSync: ConversationReadSync
  private readonly virtualMessages = new Map<string, DesktopMessage[]>()
  private readonly viewedTopics = new Map<string, DesktopConversation>()
  private readonly latestOnOpen = new Map<string, Promise<void>>()
  private readonly checkedLatestAt = new Map<string, number>()
  private refreshGeneration = 0
  private entityGeneration = 0
  private closed = false
  private activeConversationId?: string
  // 普通资料对账不应中断消息补追；移除会话才使其在途消息失效。
  private messageGenerations = new Map<string, number>()

  constructor(
    private readonly database: AccountDatabase,
    private readonly client: AuthenticatedClient,
    private readonly currentUserId: string,
    currentUserName: string,
    onMessagesChanged: (conversationId: string, failure?: MessageSendFailure) => void,
    onReadChanged: (conversationId: string) => void = onMessagesChanged,
  ) {
    this.outgoingMessages = new OutgoingMessageService(
      database,
      client,
      currentUserId,
      currentUserName,
      onMessagesChanged,
    )
    this.readSync = new ConversationReadSync(database, client, onReadChanged)
    this.database.failPendingMessages()
  }

  initialize() {
    return this.refresh()
  }

  async refresh(): Promise<void> {
    await this.synchronizeMessages(await this.refreshSnapshot())
  }

  async refreshSnapshot(): Promise<DesktopConversation[]> {
    const generation = this.entityGeneration
    const conversations = await retryNetworkAction(() => this.fetchConversations())
    if (this.closed) return []
    if (generation !== this.entityGeneration) return this.refreshSnapshot()
    this.refreshGeneration += 1
    this.database.upsertCurrentConversations(conversations)
    this.database.markConversationSnapshotLoaded()
    const currentConversationIds = new Set(conversations.map((conversation) => conversation.id))
    for (const conversationId of this.virtualMessages.keys()) {
      if (!currentConversationIds.has(conversationId) && !this.viewedTopics.has(conversationId)) {
        this.virtualMessages.delete(conversationId)
      }
    }
    return conversations
  }

  async synchronizeMessages(conversations: DesktopConversation[]) {
    const budget = createMessageSyncBudget()
    if (this.closed) return
    const jobs = selectAutomaticConversations(conversations, this.activeConversationId).map((conversation) => ({
      id: conversation.id,
      generation: this.messageGenerations.get(conversation.id) ?? 0,
      decision: budget.decide(conversation, { httpSyncedThroughSeq: this.database.getMessageSyncSeq(conversation.id) }),
    })).filter(({ decision }) => decision.type !== "skip")
    await runAutomaticMessageJobs(jobs, async ({ id, decision, generation }) => {
      const isCurrent = () => !this.closed && (this.messageGenerations.get(id) ?? 0) === generation
      if (!isCurrent()) return
      await retryNetworkAction(() => this.catchUpConversation(id, decision, isCurrent))
    })
    const allowed = new Set(conversations.map((conversation) => conversation.id))
    const generations = new Map(this.messageGenerations)
    await replayMessageUpdates({
      conversationIds: this.database.listMeetingCardConversationIds().filter((id) => allowed.has(id)),
      request: (path, body) => body ? this.client.post(path, body) : this.client.get(path),
      cursor: (id) => this.database.getMessageEventSeq(id),
      isCurrent: (id) => !this.closed && this.database.hasCurrentConversation(id) && (this.messageGenerations.get(id) ?? 0) === (generations.get(id) ?? 0),
      commit: (id, rows, removed, through) => this.database.commitMessageUpdates(id, rows.map((row) => parseMessage(row, id)), removed, through),
    })
  }

  async ensureLatestOnOpen(conversationId: string) {
    this.activeConversationId = conversationId
    const generation = this.messageGenerations.get(conversationId) ?? 0
    const existing = this.latestOnOpen.get(conversationId)
    if (existing) return existing
    const work = (async () => {
      const serverSeq =
        this.database.listConversations().find((conversation) => conversation.id === conversationId)
          ?.lastMessageSeq ?? 0
      const cached =
        this.database.listMessages(conversationId, this.currentUserId, 1).at(-1)?.seq ?? 0
      if (
        serverSeq <= 0 ||
        (serverSeq <= cached && this.checkedLatestAt.get(conversationId) === this.refreshGeneration)
      )
        return
      const page = await this.fetchMessagePage(conversationId)
      if (this.closed || generation !== (this.messageGenerations.get(conversationId) ?? 0)) return
      this.database.upsertMessages(this.captureVirtualMessages(conversationId, page.messages))
      this.checkedLatestAt.set(conversationId, this.refreshGeneration)
    })().finally(() => {
      if (this.latestOnOpen.get(conversationId) === work) this.latestOnOpen.delete(conversationId)
    })
    this.latestOnOpen.set(conversationId, work)
    return work
  }

  private async catchUpConversation(conversationId: string, decision: MessageSyncDecision, isCurrent: () => boolean) {
    if (!isCurrent() || decision.type === "skip") return
    if (decision.type === "latest") {
      const latest = await this.fetchMessagePage(conversationId, undefined, undefined, decision.limit)
      if (!isCurrent()) return
      if (latest.messages.length) {
        this.database.commitSyncedMessages(
          conversationId,
          this.captureVirtualMessages(conversationId, latest.messages),
          latest.messages.at(-1)!.seq,
        )
      }
      return
    }
    const targetSeq = decision.targetSeq
    let cursor = Math.max(decision.afterSeq, this.database.getMessageSyncSeq(conversationId))
    for (let pageIndex = 0; pageIndex < MAX_AUTO_MESSAGES_PER_CONVERSATION / AUTO_MESSAGE_PAGE_SIZE && cursor < targetSeq; pageIndex++) {
      if (!isCurrent()) return
      const page = await this.fetchMessagePage(conversationId, undefined, cursor, Math.min(AUTO_MESSAGE_PAGE_SIZE, targetSeq - cursor))
      if (!isCurrent()) return
      const next = page.messages.at(-1)?.seq ?? cursor
      if (next <= cursor) break
      this.database.commitSyncedMessages(conversationId, page.messages, next)
      cursor = next
      if (!page.hasMoreAfter) break
    }
  }

  async applyRealtimeEvent(
    name: string,
    payload: unknown,
  ): Promise<{
    conversationIds: string[]
    messages: boolean
    notification?: { message: DesktopMessage; muted: boolean }
  } | null> {
    if (name === "message.created" || name === "message.updated") {
      if (!isRecord(payload) || !isRecord(payload.message)) {
        throw new AuthFailure("invalid_realtime_event", "消息推送格式不正确")
      }
      const conversationId = requiredString(
        payload.message.conversation_id,
        128,
        "message.conversation_id",
      )
      const message = parseMessage(payload.message, conversationId)
      const alreadyPresent = this.database.hasMessage(conversationId, message.id)
      if (!this.database.hasCurrentConversation(conversationId)) {
        await this.refresh()
        return {
          conversationIds: [],
          messages: true,
          notification:
            name === "message.created" &&
            !alreadyPresent &&
            this.database.hasCurrentConversation(conversationId)
              ? {
                  message,
                  muted:
                    payload.notification_muted === true ||
                    this.database.isConversationMuted(conversationId),
                }
              : undefined,
        }
      }
      this.database.upsertMessages([message])
      if (name === "message.created") {
        this.database.applyConversationMessageSeq(
          conversationId,
          message.seq,
          message.senderType === "user" && message.senderId === this.currentUserId,
        )
      }
      this.database.touchConversationActivity(conversationId, message.createdAt)
      const parentConversationId = this.updateTopicParentPreview(conversationId)
      return {
        notification:
          name === "message.created" && !alreadyPresent
            ? {
                message,
                muted:
                  payload.notification_muted === true ||
                  this.database.isConversationMuted(conversationId),
              }
            : undefined,
        conversationIds: parentConversationId
          ? [conversationId, parentConversationId]
          : [conversationId],
        messages: true,
      }
    }
    if (name === "conversation.read_updated") {
      const conversationId = conversationIdFromEvent(payload)
      if (
        !isRecord(payload) ||
        typeof payload.last_read_seq !== "number" ||
        !Number.isSafeInteger(payload.last_read_seq) ||
        payload.last_read_seq < 0
      ) {
        throw new AuthFailure("invalid_realtime_event", "会话已读推送格式不正确")
      }
      if (!this.database.applyConversationReadSeq(conversationId, payload.last_read_seq)) {
        await this.refresh()
      }
      return { conversationIds: [conversationId], messages: false }
    }
    if (name === "conversation.pin_updated") {
      const event = parseConversationBooleanEvent(payload, "pinned")
      if (!this.database.setConversationPinned(event.conversationId, event.value)) {
        await this.refresh()
      }
      return { conversationIds: [], messages: false }
    }
    if (name === "conversation.mute_updated") {
      const event = parseConversationBooleanEvent(payload, "muted")
      if (!this.database.setConversationMuted(event.conversationId, event.value)) {
        await this.refresh()
      }
      return { conversationIds: [], messages: false }
    }
    if (name === "conversation.removed") {
      const conversationId = conversationIdFromEvent(payload)
      const ids = this.removeEntity(conversationId)
      return { conversationIds: ids, messages: false }
    }
    if (
      name === "message.reactions_updated" ||
      name === "message.choice_updated" ||
      name === "conversation.member_mentioned" ||
      name === "conversation.member_choice_received"
    ) {
      const conversationId = conversationIdFromEvent(payload)
      if (!this.database.hasCurrentConversation(conversationId)) {
        await this.refresh()
        return { conversationIds: [], messages: true }
      }
      if (name === "conversation.member_mentioned") {
        if (
          !isRecord(payload) ||
          typeof payload.last_mentioned_seq !== "number" ||
          !Number.isSafeInteger(payload.last_mentioned_seq) ||
          payload.last_mentioned_seq <= 0
        ) {
          throw new AuthFailure("invalid_realtime_event", "会话提及推送格式不正确")
        }
        this.database.applyConversationMentionSeq(conversationId, payload.last_mentioned_seq)
      }
      const messages = await retryNetworkAction(() => this.fetchMessages(conversationId))
      this.database.upsertMessages(messages)
      return { conversationIds: [conversationId], messages: true }
    }
    if (
      name === "conversation.restored" ||
      name === "topic.created" ||
      name === "topic.participated" ||
      name === "topic.archived" ||
      name === "topic.closed"
    ) {
      await this.refresh()
      return { conversationIds: [], messages: true }
    }
    return null
  }

  listConversations(selectedConversationId: string | null = null): DesktopConversation[] {
    return this.database.listConversations(selectedConversationId).map((conversation) => ({
      ...conversation,
      canSend: this.canSendMessages(conversation),
      canModerateMessages: this.canModerateMessages(conversation),
    }))
  }

  async openTopicConversation(conversationId: string): Promise<DesktopConversation> {
    this.assertConversationId(conversationId)
    const detail = await this.client.get(
      `/api/client/conversations/topics/${encodeURIComponent(conversationId)}`,
    )
    if (
      !isRecord(detail) ||
      !isRecord(detail.conversation) ||
      !isRecord(detail.parent_conversation)
    ) {
      throw new AuthFailure("invalid_response", "话题详情响应格式不正确")
    }
    let topic = parseConversation(detail.conversation, this.currentUserId)
    if (
      topic.id !== conversationId ||
      topic.type !== "topic" ||
      !topic.topic ||
      topic.topic.parentConversationId !== detail.parent_conversation.id ||
      !this.database.hasCurrentConversation(topic.topic.parentConversationId)
    ) {
      throw new AuthFailure("invalid_response", "话题所属会话不正确")
    }
    const mode = topicOpenMode(topic.topic, detail.can_participate === true)
    if (mode === "denied") throw new AuthFailure("forbidden", "当前无法参与话题")
    if (mode === "join") {
      const joined = await this.client.post(
        `/api/client/conversations/topics/${encodeURIComponent(conversationId)}/participate`,
        {},
      )
      if (!isRecord(joined) || !isRecord(joined.conversation)) {
        throw new AuthFailure("invalid_response", "参与话题响应格式不正确")
      }
      topic = parseConversation(joined.conversation, this.currentUserId)
      if (
        topic.id !== conversationId ||
        topic.type !== "topic" ||
        !topic.topic?.participating ||
        topic.topic.parentConversationId !== detail.parent_conversation.id
      ) {
        throw new AuthFailure("invalid_response", "参与话题响应格式不正确")
      }
    }
    if (topic.topic?.participating) this.database.upsertCurrentConversations([topic])
    else this.database.upsertViewedTopic(topic)
    this.database.upsertMessages(await retryNetworkAction(() => this.fetchMessages(conversationId)))
    if (topic.topic?.participating) {
      this.viewedTopics.delete(conversationId)
      return this.listConversations(conversationId).find((item) => item.id === conversationId)!
    }
    const { avatar: _avatar, payload: _payload, ...conversation } = topic
    const viewed = { ...conversation, canSend: false, canModerateMessages: false }
    this.viewedTopics.set(conversationId, viewed)
    return viewed
  }

  async markRead(conversationId: string, upToSeq: number) {
    this.assertConversationId(conversationId)
    if (!Number.isSafeInteger(upToSeq) || upToSeq <= 0) {
      throw new AuthFailure("invalid_read_seq", "已读消息序号不正确")
    }
    const lastReadSeq = this.database.getConversationReadSeq(conversationId)
    if (lastReadSeq === undefined) throw new AuthFailure("conversation_not_found", "对话不存在")
    if (upToSeq <= lastReadSeq) return
    this.readSync.enqueue(conversationId, upToSeq)
  }

  async setConversationPinned(conversationId: string, pinned: boolean) {
    this.assertConversationId(conversationId)
    if (typeof pinned !== "boolean") {
      throw new AuthFailure("invalid_conversation_pin", "会话置顶状态不正确")
    }
    const path = `/api/client/conversations/${encodeURIComponent(conversationId)}/pin`
    const data = pinned ? await this.client.put(path, {}) : await this.client.delete(path)
    if (
      !isRecord(data) ||
      data.conversation_id !== conversationId ||
      typeof data.pinned !== "boolean"
    ) {
      throw new AuthFailure("invalid_response", "会话置顶响应格式不正确")
    }
    if (!this.database.setConversationPinned(conversationId, data.pinned)) {
      throw new AuthFailure("conversation_not_found", "对话不存在")
    }
    return this.listConversations()
  }

  async setConversationMuted(conversationId: string, muted: boolean) {
    this.assertConversationId(conversationId)
    if (typeof muted !== "boolean") {
      throw new AuthFailure("invalid_conversation_mute", "会话免打扰状态不正确")
    }
    const path = `/api/client/conversations/${encodeURIComponent(conversationId)}/mute`
    const data = muted ? await this.client.put(path, {}) : await this.client.delete(path)
    if (
      !isRecord(data) ||
      data.conversation_id !== conversationId ||
      typeof data.muted !== "boolean"
    ) {
      throw new AuthFailure("invalid_response", "会话免打扰响应格式不正确")
    }
    if (!this.database.setConversationMuted(conversationId, data.muted)) {
      throw new AuthFailure("conversation_not_found", "对话不存在")
    }
    return this.listConversations()
  }

  async dismissConversation(conversationId: string) {
    this.assertConversationId(conversationId)
    const data = await this.client.delete(
      `/api/client/conversations/${encodeURIComponent(conversationId)}`,
    )
    if (!isRecord(data) || data.conversation_id !== conversationId) {
      throw new AuthFailure("invalid_response", "删除对话响应格式不正确")
    }
    this.database.removeCurrentConversation(conversationId)
    this.virtualMessages.delete(conversationId)
    return this.listConversations()
  }

  listLocalTopics(conversationId: string, offset: number, keyword: string) {
    this.assertCurrentConversation(conversationId)
    return this.database.listLocalTopics(conversationId, offset, keyword)
  }

  listLocalAttachments(conversationId: string, offset: number, keyword: string) {
    this.assertCurrentConversation(conversationId)
    return this.database.listLocalAttachments(conversationId, offset, keyword)
  }

  async getConversationInfo(conversationId: string) {
    const conversation = this.requireReadableConversation(conversationId)
    const payload = this.database.getConversationPayload(conversationId)
    if (!isRecord(payload)) throw new AuthFailure("invalid_conversation", "会话信息不可用")
    const info = {
      announcement: typeof payload.announcement === "string" ? payload.announcement : "",
      visibility: typeof payload.visibility === "string" ? payload.visibility : "private",
      members: Array.isArray(payload.members)
        ? payload.members.filter(isRecord).flatMap((member) => {
            if (
              typeof member.id !== "string" ||
              !member.id ||
              member.id.length > 128 ||
              (member.type !== undefined && member.type !== "user" && member.type !== "app")
            )
              return []
            return [
              {
                id: member.id,
                type: member.type === "app" ? ("app" as const) : ("user" as const),
                name:
                  (typeof member.nickname === "string" && member.nickname) ||
                  (typeof member.name === "string" && member.name) ||
                  member.id,
                role: member.role === "owner" || member.role === "admin" ? member.role : "member",
              },
            ]
          })
        : [],
      projects:
        conversation.type === "group" && Array.isArray(payload.projects)
          ? payload.projects.filter(isRecord).flatMap((project) => {
              if (
                typeof project.id !== "string" ||
                !project.id ||
                project.id.length > 128 ||
                typeof project.name !== "string" ||
                !project.name ||
                project.name.length > 256
              )
                return []
              return [
                {
                  id: project.id,
                  name: project.name,
                  description: typeof project.description === "string" ? project.description : "",
                },
              ]
            })
          : [],
    }
    if (conversation.type !== "topic") return info
    if (conversation.topic?.archived) return { ...info, canArchiveTopic: false }
    const detail = await this.client.get(
      `/api/client/conversations/topics/${encodeURIComponent(conversationId)}`,
    )
    if (
      !isRecord(detail) ||
      !isRecord(detail.conversation) ||
      detail.conversation.id !== conversationId ||
      typeof detail.can_archive !== "boolean"
    ) {
      throw new AuthFailure("invalid_response", "话题权限响应格式不正确")
    }
    return { ...info, canArchiveTopic: detail.can_archive }
  }

  async addGroupMembers(input: { conversationId: string; memberIds: string[]; appIds: string[] }) {
    this.assertCurrentConversation(input.conversationId, "group")
    const data = await this.client.post(
      `/api/client/conversations/${encodeURIComponent(input.conversationId)}/members`,
      {
        member_ids: validEntityIds(input.memberIds, "群聊成员"),
        app_ids: validEntityIds(input.appIds, "群聊应用"),
      },
    )
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "添加群聊成员响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    if (conversation.id !== input.conversationId) {
      throw new AuthFailure("invalid_response", "添加群聊成员响应格式不正确")
    }
    this.database.upsertCurrentConversations([conversation])
    if (isRecord(data.message)) {
      this.database.upsertMessages([parseMessage(data.message, input.conversationId)])
    }
    return this.database
      .listConversations(input.conversationId)
      .find((item) => item.id === input.conversationId)!
  }

  async uploadGroupAvatar(conversationId: string, bytes: ArrayBuffer) {
    this.assertCurrentConversation(conversationId, "group")
    if (!isValidAvatarUpload(bytes)) {
      throw new AuthFailure("invalid_avatar", "请选择不超过 1MiB 的 WebP 群头像")
    }
    const data = await this.client.postFile(
      `/api/client/conversations/${encodeURIComponent(conversationId)}/avatar`,
      {},
      { bytes, name: "avatar.webp", contentType: "image/webp" },
    )
    if (
      !isRecord(data) ||
      !isRecord(data.conversation) ||
      typeof data.conversation.avatar !== "string" ||
      !data.conversation.avatar ||
      data.conversation.avatar.length > 4096
    ) {
      throw new AuthFailure("invalid_response", "群头像上传响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    if (conversation.id !== conversationId || conversation.type !== "group") {
      throw new AuthFailure("invalid_response", "群头像上传响应格式不正确")
    }
    this.database.upsertCurrentConversations([conversation])
    if (isRecord(data.message)) {
      this.database.upsertMessages([parseMessage(data.message, conversationId)])
    }
    return { conversation, avatarUrl: data.conversation.avatar }
  }

  async manageGroup(input: ManageGroupInput) {
    const id = input.conversationId
    this.assertCurrentConversation(id, "group")
    const groupPath = `/api/client/conversations/groups/${encodeURIComponent(id)}`
    let data: unknown
    switch (input.action) {
      case "name":
      case "announcement": {
        const value = input.value.trim()
        if (
          (input.action === "name" && (!value || Array.from(value).length > 50)) ||
          (input.action === "announcement" && Array.from(value).length > 200)
        ) {
          throw new AuthFailure("invalid_group_value", "群聊信息不正确")
        }
        data = await this.client.patch(`${groupPath}/${input.action}`, { [input.action]: value })
        break
      }
      case "public":
      case "private":
      case "leave":
        data = await this.client.post(`${groupPath}/${input.action}`, {})
        break
      case "dissolve":
        data = await this.client.delete(groupPath)
        break
      case "remove-member": {
        if (
          typeof input.memberId !== "string" ||
          !input.memberId ||
          input.memberId.length > 128 ||
          (input.memberType !== "user" && input.memberType !== "app")
        ) {
          throw new AuthFailure("invalid_member", "群成员不正确")
        }
        const member = encodeURIComponent(input.memberId)
        data = await this.client.delete(
          `${groupPath}/members/${input.memberType === "app" ? "app/" : ""}${member}`,
        )
        break
      }
      case "set-member-role": {
        if (
          typeof input.memberId !== "string" ||
          !input.memberId ||
          input.memberId.length > 128 ||
          (input.memberType !== "user" && input.memberType !== "app") ||
          (input.role !== "admin" && input.role !== "member")
        ) {
          throw new AuthFailure("invalid_member", "群成员角色不正确")
        }
        data = await this.client.patch(
          `${groupPath}/members/${input.memberType}/${encodeURIComponent(input.memberId)}/role`,
          { role: input.role },
        )
        break
      }
      case "unbind-project": {
        if (
          typeof input.projectId !== "string" ||
          !input.projectId ||
          input.projectId.length > 128
        ) {
          throw new AuthFailure("invalid_project", "项目标识不正确")
        }
        data = await this.client.delete(
          `/api/client/conversations/${encodeURIComponent(id)}/projects/${encodeURIComponent(input.projectId)}`,
        )
        if (!isRecord(data)) throw new AuthFailure("invalid_response", "解除项目关联响应格式不正确")
        const payload = this.database.getConversationPayload(id)
        if (!isRecord(payload)) throw new AuthFailure("invalid_conversation", "会话信息不可用")
        const projects = Array.isArray(payload.projects) ? payload.projects.filter(isRecord) : []
        const conversation = parseConversation(
          {
            ...payload,
            projects: projects.filter((project) => project.id !== input.projectId),
          },
          this.currentUserId,
        )
        this.database.upsertCurrentConversations([conversation])
        return this.database.listConversations(id).find((item) => item.id === id)!
      }
      default:
        throw new AuthFailure("invalid_group_action", "群聊操作不正确")
    }
    if (input.action === "leave" || input.action === "dissolve") {
      if (!isRecord(data) || data.conversation_id !== id) {
        throw new AuthFailure("invalid_response", "群聊操作响应格式不正确")
      }
      this.database.removeCurrentConversation(id)
      return null
    }
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "群聊操作响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    if (conversation.id !== id) throw new AuthFailure("invalid_response", "群聊操作响应格式不正确")
    this.database.upsertCurrentConversations([conversation])
    if (isRecord(data.message)) this.database.upsertMessages([parseMessage(data.message, id)])
    return this.database.listConversations(id).find((item) => item.id === id)!
  }

  async bindConversationProject(conversationId: string, projectId: string) {
    this.assertCurrentConversation(conversationId, "group")
    if (typeof projectId !== "string" || !projectId || projectId.length > 128) {
      throw new AuthFailure("invalid_project", "项目标识不正确")
    }
    const project = await this.client.get(`/api/client/projects/${encodeURIComponent(projectId)}`)
    if (
      !isRecord(project) ||
      project.id !== projectId ||
      typeof project.name !== "string" ||
      !project.name ||
      project.name.length > 256 ||
      project.is_personal !== false
    ) {
      throw new AuthFailure("invalid_response", "项目详情响应格式不正确")
    }
    const result = await this.client.put(
      `/api/client/conversations/${encodeURIComponent(conversationId)}/projects/${encodeURIComponent(projectId)}`,
      {},
    )
    if (!isRecord(result)) throw new AuthFailure("invalid_response", "关联项目响应格式不正确")
    const payload = this.database.getConversationPayload(conversationId)
    if (!isRecord(payload)) throw new AuthFailure("invalid_conversation", "会话信息不可用")
    const projects = Array.isArray(payload.projects) ? payload.projects.filter(isRecord) : []
    const conversation = parseConversation(
      {
        ...payload,
        projects: [
          ...projects.filter((item) => item.id !== projectId),
          {
            id: projectId,
            name: project.name,
            description: typeof project.description === "string" ? project.description : "",
            avatar: typeof project.avatar === "string" ? project.avatar : "",
          },
        ],
      },
      this.currentUserId,
    )
    this.database.upsertCurrentConversations([conversation])
    return this.database
      .listConversations(conversationId)
      .find((item) => item.id === conversationId)!
  }

  async archiveTopic(conversationId: string) {
    this.assertConversationId(conversationId)
    const current = this.database
      .listConversations(conversationId)
      .find((conversation) => conversation.id === conversationId)
    if (current?.type !== "topic" || current.topic?.archived) {
      throw new AuthFailure("topic_not_found", "话题不存在或已关闭")
    }
    const data = await this.client.post(
      `/api/client/conversations/topics/${encodeURIComponent(conversationId)}/archive`,
      {},
    )
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "关闭话题响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    if (
      conversation.id !== conversationId ||
      conversation.type !== "topic" ||
      !conversation.topic?.archived
    ) {
      throw new AuthFailure("invalid_response", "关闭话题响应格式不正确")
    }
    this.database.upsertCurrentConversations([conversation])
    return conversation
  }

  private requireReadableConversation(conversationId: string): DesktopConversation {
    this.assertConversationId(conversationId)
    const current = this.database
      .listConversations(conversationId)
      .find((item) => item.id === conversationId)
    const conversation = current ?? this.viewedTopics.get(conversationId)
    if (
      !conversation ||
      (!current &&
        !this.database.hasCurrentConversation(conversation.topic?.parentConversationId ?? ""))
    ) {
      throw new AuthFailure("conversation_not_found", "对话不存在")
    }
    return conversation
  }

  private assertCurrentConversation(conversationId: string, type?: string) {
    this.assertConversationId(conversationId)
    const conversation = this.database
      .listConversations(conversationId)
      .find((item) => item.id === conversationId)
    if (!conversation || (type && conversation.type !== type) || conversation.type === "topic") {
      throw new AuthFailure("conversation_not_found", "对话不存在")
    }
  }

  async createGroupConversation(input: { name: string; memberIds: string[]; appIds: string[] }) {
    const name = typeof input.name === "string" ? input.name.trim() : ""
    if (!name || name.length > 256) {
      throw new AuthFailure("invalid_group_name", "请输入有效的群聊名称")
    }
    const memberIds = validEntityIds(input.memberIds, "群聊成员")
    const appIds = validEntityIds(input.appIds, "群聊应用")
    const data = await this.client.post("/api/client/conversations/groups", {
      name,
      member_ids: memberIds,
      app_ids: appIds,
    })
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "创建群聊响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    this.database.upsertCurrentConversations([conversation])
    return this.database.listConversations().find((item) => item.id === conversation.id)!
  }

  async openContactConversation(input: {
    type: "user" | "app" | "group"
    id: string
    joined?: boolean
  }) {
    this.assertConversationId(input.id)
    const path =
      input.type === "user"
        ? "/api/client/conversations/direct"
        : input.type === "app"
          ? "/api/client/conversations/apps"
          : input.joined
            ? `/api/client/conversations/${encodeURIComponent(input.id)}/restore`
            : `/api/client/conversations/groups/${encodeURIComponent(input.id)}/join`
    const body =
      input.type === "user"
        ? { user_id: input.id }
        : input.type === "app"
          ? { app_id: input.id }
          : {}
    const data = await this.client.post(path, body)
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "会话操作响应格式不正确")
    }
    const conversation = parseConversation(data.conversation, this.currentUserId)
    this.database.upsertCurrentConversations([conversation])
    return this.database.listConversations().find((item) => item.id === conversation.id)!
  }

  applyEntity(payload: unknown, revision: number) {
    this.entityGeneration += 1
    return this.database.applyConversationEntity(parseConversation(payload, this.currentUserId), revision)
  }

  removeEntity(id: string) {
    this.entityGeneration += 1
    const ids = this.database.removeConversationTree(id)
    for (const child of new Set([id, ...ids])) {
      this.messageGenerations.set(child, (this.messageGenerations.get(child) ?? 0) + 1)
      this.latestOnOpen.delete(child)
      this.checkedLatestAt.delete(child)
      this.virtualMessages.delete(child)
      this.viewedTopics.delete(child)
    }
    return ids
  }

  getAvatarDescriptor(type: "group" | "topic", entityId: string): AvatarDescriptor | undefined {
    return avatarDescriptorFromConversationPayload(
      type,
      entityId,
      this.database.getConversationPayload(entityId),
    )
  }

  getLocalMessageContext(conversationId: string, messageId: string) {
    this.requireReadableConversation(conversationId)
    if (typeof messageId !== "string" || !messageId || messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    const seq = this.database.getMessageSeq(conversationId, messageId)
    if (seq === null) throw new AuthFailure("message_not_found", "本地消息不存在")
    const before = this.database.listMessages(conversationId, this.currentUserId, 20, seq)
    const target = this.database.listMessages(
      conversationId,
      this.currentUserId,
      1,
      Math.min(Number.MAX_SAFE_INTEGER, seq + 1),
    )
    const after = this.database.listMessages(conversationId, this.currentUserId, 20, undefined, seq)
    const messages = [...before, ...target, ...after]
    const first = messages[0]
    const last = messages.at(-1)
    return {
      messages,
      hasMoreBefore: Boolean(first && this.database.hasMessagesBefore(conversationId, first.seq)),
      hasMoreAfter: Boolean(last && this.database.hasMessagesAfter(conversationId, last.seq)),
    }
  }

  listLocalMessagesAfter(conversationId: string, afterSeq: number) {
    this.requireReadableConversation(conversationId)
    if (!Number.isSafeInteger(afterSeq) || afterSeq <= 0) {
      throw new AuthFailure("invalid_message_seq", "消息序号不正确")
    }
    const rows = this.database.listMessages(
      conversationId,
      this.currentUserId,
      51,
      undefined,
      afterSeq,
    )
    const messages = rows.slice(0, 50)
    return {
      messages,
      hasMoreBefore: Boolean(
        messages[0] && this.database.hasMessagesBefore(conversationId, messages[0].seq),
      ),
      hasMoreAfter: rows.length > 50,
    }
  }

  listMessages(conversationId: string, latestLimit?: number): DesktopMessage[] {
    this.assertConversationId(conversationId)
    if (
      latestLimit !== undefined &&
      (!Number.isSafeInteger(latestLimit) || latestLimit < 1 || latestLimit > 10_000)
    ) {
      throw new AuthFailure("invalid_message_limit", "消息加载数量不正确")
    }
    const messages = this.database.listMessages(conversationId, this.currentUserId, latestLimit)
    return this.withVirtualMessages(
      conversationId,
      latestLimit === undefined ? messages : contiguousMessageSuffix(messages),
    )
  }

  sendTextMessage(...args: Parameters<OutgoingMessageService["sendTextMessage"]>) {
    return this.withVirtualMessages(args[0], this.outgoingMessages.sendTextMessage(...args))
  }

  async sendRichMessage(input: Omit<SendRichMessageInput, "targetId">) {
    this.assertConversationId(input.conversationId)
    const normalized = normalizeOutgoingRichMessageBody(input.body)
    if (
      input.clientMessageId !== undefined &&
      (typeof input.clientMessageId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.clientMessageId))
    ) {
      throw new AuthFailure("invalid_client_message_id", "消息请求 ID 格式不正确")
    }
    if (
      input.replyToMessageId !== undefined &&
      (!input.replyToMessageId || input.replyToMessageId.length > 128)
    ) {
      throw new AuthFailure("invalid_reply_message", "回复的消息不正确")
    }
    const data = await this.client.post(
      `/api/client/conversations/${encodeURIComponent(input.conversationId)}/messages`,
      {
        client_message_id: input.clientMessageId ?? randomUUID(),
        ...(input.replyToMessageId ? { reply_to_message_id: input.replyToMessageId } : {}),
        body: normalized,
      },
    )
    if (!isRecord(data) || !isRecord(data.message)) {
      throw new AuthFailure("invalid_response", "发送富消息响应格式不正确")
    }
    const message = parseMessage(data.message, input.conversationId)
    this.database.upsertMessages([message])
    this.database.touchConversationActivity(input.conversationId, message.createdAt)
    return this.listMessages(input.conversationId)
  }

  sendFileMessage(...args: Parameters<OutgoingMessageService["sendFileMessage"]>) {
    return this.withVirtualMessages(args[0], this.outgoingMessages.sendFileMessage(...args))
  }

  sendImageMessage(...args: Parameters<OutgoingMessageService["sendImageMessage"]>) {
    return this.withVirtualMessages(args[0], this.outgoingMessages.sendImageMessage(...args))
  }

  sendVideoMessage(...args: Parameters<OutgoingMessageService["sendVideoMessage"]>) {
    return this.withVirtualMessages(args[0], this.outgoingMessages.sendVideoMessage(...args))
  }

  readOutgoingMedia(...args: Parameters<OutgoingMessageService["readOutgoingMedia"]>) {
    return this.outgoingMessages.readOutgoingMedia(...args)
  }

  getOutgoingMedia(...args: Parameters<OutgoingMessageService["getOutgoingMedia"]>) {
    return this.outgoingMessages.getOutgoingMedia(...args)
  }

  retryMessage(...args: Parameters<OutgoingMessageService["retryMessage"]>) {
    return this.withVirtualMessages(args[0], this.outgoingMessages.retryMessage(...args))
  }

  async createMessageTopic(conversationId: string, messageId: string) {
    this.assertConversationId(conversationId)
    if (!messageId || messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    const data = await this.client.post(
      `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/topic`,
      {},
    )
    if (!isRecord(data) || !isRecord(data.conversation)) {
      throw new AuthFailure("invalid_response", "创建话题响应格式不正确")
    }
    const topicConversation = parseConversation(data.conversation, this.currentUserId)
    if (topicConversation.type !== "topic" || !topicConversation.topic) {
      throw new AuthFailure("invalid_response", "创建话题响应格式不正确")
    }
    this.database.upsertCurrentConversations([topicConversation])
    this.database.setMessageTopic(conversationId, messageId, {
      conversationId: topicConversation.id,
      archived: topicConversation.topic.archived,
    })
    const conversations = this.listConversations()
    return {
      conversation:
        conversations.find((conversation) => conversation.id === topicConversation.id) ??
        topicConversation,
      conversations,
      messages: this.listMessages(conversationId),
      created: data.created === true,
    }
  }

  async forwardMessages(
    input: Omit<ForwardMessagesInput, "targetId">,
  ): Promise<ForwardMessagesResult> {
    const request = validateForwardRequest(input)
    if (!this.database.hasCurrentConversation(request.sourceConversationId)) {
      throw new AuthFailure("conversation_not_found", "来源对话不存在")
    }
    const data = await this.client.post(
      `/api/client/conversations/${encodeURIComponent(request.sourceConversationId)}/messages/forward`,
      {
        client_forward_id: request.clientForwardId,
        message_ids: request.messageIds,
        mode: request.mode,
        target_conversation_ids: request.targetConversationIds,
      },
    )
    const response = normalizeForwardResponse(data, request.targetConversationIds, parseMessage)
    for (const result of response.results) {
      if (result.status !== "sent") continue
      this.database.upsertMessages(result.messages)
      for (const message of result.messages) {
        this.database.applyConversationMessageSeq(result.conversationId, message.seq, true)
      }
      const latest = result.messages.at(-1)!
      this.database.touchConversationActivity(result.conversationId, latest.createdAt)
      this.updateTopicParentPreview(result.conversationId)
    }
    return response
  }

  async revokeMessage(conversationId: string, messageId: string) {
    this.assertConversationId(conversationId)
    if (!messageId || messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    const data = await this.client.post(
      `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/revoke`,
      {},
    )
    if (!isRecord(data) || !isRecord(data.message) || !isRecord(data.system_message)) {
      throw new AuthFailure("invalid_response", "撤回消息响应格式不正确")
    }
    const message = parseMessage(data.message, conversationId)
    const systemMessage = parseMessage(data.system_message, conversationId)
    this.database.upsertMessages([message, systemMessage])
    this.database.touchConversationActivity(conversationId, systemMessage.createdAt)
    this.updateTopicParentPreview(conversationId)
    return this.listMessages(conversationId)
  }

  close() {
    this.closed = true
    this.entityGeneration += 1
    this.readSync.close()
    this.outgoingMessages.close()
  }

  async listMessageReactionUsers(
    input: Omit<MessageReactionUsersInput, "targetId">,
  ): Promise<DesktopMessageReactionUser[]> {
    this.assertConversationId(input.conversationId)
    if (!input.messageId || input.messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    if (!input.text.trim() || input.text.length > 64) {
      throw new AuthFailure("invalid_reaction", "消息表情不正确")
    }
    const search = new URLSearchParams({ text: input.text })
    const data = await this.client.get(
      `/api/client/conversations/${encodeURIComponent(input.conversationId)}/messages/${encodeURIComponent(input.messageId)}/reactions/users?${search.toString()}`,
    )
    if (
      !isRecord(data) ||
      data.conversation_id !== input.conversationId ||
      data.message_id !== input.messageId ||
      data.text !== input.text ||
      !Array.isArray(data.users)
    ) {
      throw new AuthFailure("invalid_response", "消息表情参与者响应格式不正确")
    }
    return data.users.map((value) => {
      if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) {
        throw new AuthFailure("invalid_response", "消息表情参与者响应格式不正确")
      }
      return {
        id: value.id,
        name: typeof value.name === "string" ? value.name : "",
        ...(value.type === "app" ? { type: "app" as const } : {}),
      }
    })
  }

  async setMessageReaction(
    input: Omit<SetMessageReactionInput, "targetId">,
  ): Promise<DesktopMessage[]> {
    this.assertConversationId(input.conversationId)
    if (!input.messageId || input.messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    if (!input.text.trim() || input.text.length > 64 || typeof input.reacted !== "boolean") {
      throw new AuthFailure("invalid_reaction", "消息表情不正确")
    }
    const data = await this.client.put(
      `/api/client/conversations/${encodeURIComponent(input.conversationId)}/messages/${encodeURIComponent(input.messageId)}/reactions`,
      { reacted: input.reacted, text: input.text },
    )
    if (
      !isRecord(data) ||
      data.conversation_id !== input.conversationId ||
      data.message_id !== input.messageId ||
      !Number.isSafeInteger(data.reaction_version) ||
      Number(data.reaction_version) < 0 ||
      !Array.isArray(data.reactions) ||
      data.reactions.some(
        (reaction) =>
          !isRecord(reaction) ||
          typeof reaction.text !== "string" ||
          !reaction.text ||
          !Number.isSafeInteger(reaction.count) ||
          Number(reaction.count) <= 0 ||
          (reaction.reacted_by_me !== undefined && typeof reaction.reacted_by_me !== "boolean"),
      )
    ) {
      throw new AuthFailure("invalid_response", "消息表情响应格式不正确")
    }
    if (
      !this.database.updateMessageReactions(
        input.conversationId,
        input.messageId,
        Number(data.reaction_version),
        data.reactions,
      )
    ) {
      throw new AuthFailure("message_not_found", "消息不存在")
    }
    return this.listMessages(input.conversationId)
  }

  async submitChoiceResponse(
    input: Omit<SubmitChoiceResponseInput, "targetId">,
  ): Promise<DesktopMessage[]> {
    this.assertConversationId(input.conversationId)
    if (!input.messageId || input.messageId.length > 128) {
      throw new AuthFailure("invalid_message", "消息不存在")
    }
    if (
      !Array.isArray(input.optionIds) ||
      input.optionIds.length === 0 ||
      input.optionIds.length > 100 ||
      input.optionIds.some((id) => typeof id !== "string" || !id || id.length > 128)
    ) {
      throw new AuthFailure("invalid_choice", "请选择有效选项")
    }
    const optionIds = Array.from(new Set(input.optionIds))
    const data = await this.client.put(
      `/api/client/conversations/${encodeURIComponent(input.conversationId)}/messages/${encodeURIComponent(input.messageId)}/choice-response`,
      { option_ids: optionIds },
    )
    if (
      !isRecord(data) ||
      data.conversation_id !== input.conversationId ||
      data.message_id !== input.messageId ||
      !normalizeDesktopMessageChoiceState(data.choice)
    ) {
      throw new AuthFailure("invalid_response", "选择响应格式不正确")
    }
    if (!this.database.updateMessageChoice(input.conversationId, input.messageId, data.choice)) {
      throw new AuthFailure("message_not_found", "消息不存在")
    }
    return this.listMessages(input.conversationId)
  }

  async loadBeforeMessages(
    conversationId: string,
    beforeSeq: number,
    loadedCount: number,
  ): Promise<DesktopMessagePage> {
    this.assertConversationId(conversationId)
    if (!Number.isSafeInteger(beforeSeq) || beforeSeq < 1) {
      throw new AuthFailure("invalid_message_cursor", "消息游标不正确")
    }
    if (!Number.isSafeInteger(loadedCount) || loadedCount < 1 || loadedCount > 10_000) {
      throw new AuthFailure("invalid_message_limit", "消息加载数量不正确")
    }
    const localMessages = this.database.listMessages(
      conversationId,
      this.currentUserId,
      MESSAGE_PAGE_SIZE,
      beforeSeq,
      undefined,
      "confirmed",
    )
    // The renderer merges history pages into its bounded window, not the latest tail.
    if (isCompleteLocalPage(localMessages, beforeSeq)) {
      return {
        messages: this.withPendingHistoryMessages(conversationId, beforeSeq, localMessages),
        hasMoreBefore: localMessages[0].seq > 1,
      }
    }
    const page = await retryNetworkAction(() => this.fetchMessagePage(conversationId, beforeSeq))
    const storedMessages = this.captureVirtualMessages(conversationId, page.messages)
    this.database.upsertMessages(storedMessages)
    const confirmed = this.database.listMessages(
      conversationId,
      this.currentUserId,
      MESSAGE_PAGE_SIZE,
      beforeSeq,
      undefined,
      "confirmed",
    )
    return {
      messages: this.withPendingHistoryMessages(conversationId, beforeSeq, confirmed),
      hasMoreBefore: page.hasMoreBefore,
    }
  }

  private withPendingHistoryMessages(
    conversationId: string,
    beforeSeq: number,
    confirmed: DesktopMessage[],
  ) {
    if (!confirmed.length) return []
    const pending = this.database.listMessages(
      conversationId,
      this.currentUserId,
      MESSAGE_PAGE_SIZE,
      beforeSeq,
      confirmed[0].seq - 1,
      "pending",
    )
    return mergeLocalMessageWindows(confirmed, pending).messages
  }

  private canSendMessages(conversation: DesktopConversation) {
    const payload = this.database.getConversationPayload(conversation.id)
    return !isRecord(payload) || payload.can_send !== false
  }

  private canModerateMessages(conversation: DesktopConversation) {
    const payload = this.database.getConversationPayload(conversation.id)
    if (!isRecord(payload)) return false
    const topic = isRecord(payload.topic) ? payload.topic : undefined
    const groupConversation =
      conversation.type === "group" ||
      (conversation.type === "topic" && topic?.parent_conversation_type === "group")
    if (!groupConversation || !Array.isArray(payload.members)) return false
    const currentMember = payload.members.find(
      (member) => isRecord(member) && member.type === "user" && member.id === this.currentUserId,
    )
    return (
      isRecord(currentMember) && (currentMember.role === "owner" || currentMember.role === "admin")
    )
  }

  private assertConversationId(conversationId: string) {
    if (typeof conversationId !== "string" || !conversationId || conversationId.length > 128) {
      throw new AuthFailure("invalid_conversation", "会话不存在")
    }
  }

  private async fetchConversations(): Promise<StoredConversation[]> {
    const data = await this.client.get("/api/client/conversations")
    if (!isRecord(data) || !Array.isArray(data.conversations)) {
      throw new AuthFailure("invalid_response", "会话列表响应格式不正确")
    }
    return data.conversations
      .slice(0, 30)
      .map((conversation) => parseConversation(conversation, this.currentUserId))
  }

  private updateTopicParentPreview(topicConversationId: string) {
    const payload = this.database.getConversationPayload(topicConversationId)
    const topic = isRecord(payload) ? payload.topic : undefined
    if (!isRecord(topic)) return null
    const parentConversationId =
      typeof topic.parent_conversation_id === "string" ? topic.parent_conversation_id : ""
    const sourceMessageId =
      typeof topic.source_message_id === "string" ? topic.source_message_id : ""
    if (!parentConversationId || !sourceMessageId) return null

    const recentReplies = this.database
      .listMessages(topicConversationId, this.currentUserId)
      .filter(
        (message) =>
          (message.senderType === "user" || message.senderType === "app") &&
          message.body.type !== "revoked",
      )
      .slice(-3)
      .map((message) => ({
        id: message.id,
        created_at: message.createdAt,
        sender: { id: message.senderId, type: message.senderType },
        summary: message.content,
      }))
    return this.database.updateMessageTopicRecentReplies(
      parentConversationId,
      sourceMessageId,
      recentReplies,
    )
      ? parentConversationId
      : null
  }

  private async fetchMessages(conversationId: string): Promise<StoredMessage[]> {
    const messages = (await this.fetchMessagePage(conversationId)).messages
    return this.captureVirtualMessages(conversationId, messages)
  }

  private captureVirtualMessages(conversationId: string, messages: StoredMessage[]) {
    const virtualMessages = messages.flatMap(({ payload: _payload, ...message }) =>
      message.virtualType === "topic_source" ? [message] : [],
    )
    if (virtualMessages.length > 0) this.virtualMessages.set(conversationId, virtualMessages)
    return messages.filter((message) => message.virtualType !== "topic_source")
  }

  private withVirtualMessages(conversationId: string, messages: DesktopMessage[]) {
    const virtualMessages = this.virtualMessages.get(conversationId) ?? []
    if (virtualMessages.length === 0) return messages
    const virtualIds = new Set(virtualMessages.map((message) => message.id))
    return [...virtualMessages, ...messages.filter((message) => !virtualIds.has(message.id))]
  }

  private async fetchMessagePage(conversationId: string, beforeSeq?: number, afterSeq?: number, limit = MESSAGE_PAGE_SIZE) {
    const search = new URLSearchParams({ limit: String(limit) })
    if (beforeSeq !== undefined) search.set("before_seq", String(beforeSeq))
    if (afterSeq !== undefined) search.set("after_seq", String(afterSeq))
    const data = await this.client.get(
      `/api/client/conversations/${encodeURIComponent(conversationId)}/messages?${search}`,
    )
    if (!isRecord(data) || !Array.isArray(data.messages) || !isRecord(data.page)) {
      throw new AuthFailure("invalid_response", "聊天记录响应格式不正确")
    }
    if (
      typeof data.page.has_more_before !== "boolean" ||
      typeof data.page.has_more_after !== "boolean"
    ) {
      throw new AuthFailure("invalid_response", "聊天记录分页信息格式不正确")
    }
    return {
      messages: data.messages.map((message) => parseMessage(message, conversationId)),
      hasMoreBefore: data.page.has_more_before,
      hasMoreAfter: data.page.has_more_after,
    }
  }
}

function validEntityIds(values: string[], label: string) {
  if (!Array.isArray(values) || values.length > 500) {
    throw new AuthFailure("invalid_group_members", `${label}不正确`)
  }
  const result = values.map((value) => {
    if (typeof value !== "string" || !value || value.length > 128) {
      throw new AuthFailure("invalid_group_members", `${label}不正确`)
    }
    return value
  })
  return Array.from(new Set(result))
}
