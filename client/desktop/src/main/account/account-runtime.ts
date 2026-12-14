import { createHash } from "node:crypto"
import { contactLink, parseContactLink } from "../../../../shared/contact-links.ts"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import {
  createPushPresenceReporter,
  PUSH_PRESENCE_HEARTBEAT_MS,
} from "../../../../shared/push-presence.ts"
import type { Session } from "electron"
import type {
  AvatarRequest,
  AccountDataChangedEvent,
  AccountDataDomain,
  AccountDataSyncEvent,
  AvatarResult,
  ConversationPresenceEvent,
  CreateGroupConversationInput,
  DesktopContactDirectory,
  DesktopConversation,
  DesktopConversationMember,
  DesktopMessage,
  DesktopMessagePage,
  FriendRequestListInput,
  ForwardMessagesInput,
  LocalSearchInput,
  ManageGroupInput,
  MessageReactionUsersInput,
  OpenContactConversationInput,
  SaveClientAppInput,
  SendRichMessageInput,
  SetMessageReactionInput,
  SubmitChoiceResponseInput,
  UpdateClientAppInput,
  UpdateProfileInput,
} from "../../shared/account-data"
import { AuthFailure, isRecord, type AuthUser } from "../../shared/auth"
import type { CachedMedia, MediaCacheRequest, MediaDownloadProgress } from "../../shared/media"
import { AccountDatabase } from "./account-database"
import { AvatarManager } from "./avatar-manager"
import type { AvatarDescriptor, AvatarResource } from "./avatar-types"
import { AuthenticatedClient } from "./authenticated-client"
import { parseUser } from "../auth/auth-api"
import { isValidAvatarUpload } from "../message-files/selection-policy"
import { ClientAppManager } from "./client-app-manager"
import { ContactManager } from "./contact-manager"
import { ConversationManager } from "./conversation-manager"
import { conversationIdFromEvent } from "./conversation-parser"
import { GroupProfileSyncCache } from "../../../../shared/group-profile-sync-cache.ts"
import { createDesktopEntitySync } from "./entity-sync"
import { parseConversationMembers } from "./conversation-members"
import { parseConversationPresenceEvent } from "./conversation-presence"
import { parseConversationTopic } from "./conversation-topic"
import { MediaManager } from "./media-manager"
import { incomingMessageNotification } from "./message-notification-policy"
import { ProjectManager } from "./project-manager"
import { ProjectTaskManager } from "./project-task-manager"
import { RealtimeManager, type RealtimeEvent } from "./realtime-manager"
import { SearchManager } from "./search-manager"
import type { IncomingMessageNotification } from "../../shared/desktop"

export class AccountRuntime {
  private database?: AccountDatabase
  private client?: AuthenticatedClient
  private conversationManager?: ConversationManager
  private contactManager?: ContactManager
  private clientAppManager?: ClientAppManager
  private projectManager?: ProjectManager
  private projectTaskManager?: ProjectTaskManager
  private avatarManager?: AvatarManager
  private currentUserAvatar?: AvatarDescriptor
  private mediaManager?: MediaManager
  private searchManager?: SearchManager
  private realtimeManager?: RealtimeManager
  private entitySync?: ReturnType<typeof createDesktopEntitySync>
  private initialization?: Promise<void>
  private revision = 0
  private initialized = false
  private initialConversations: Promise<void> = Promise.resolve()
  private closed = false
  private realtimeReady = false
  private pushPresence?: ReturnType<typeof createPushPresenceReporter>
  private pushPresenceTimer?: ReturnType<typeof setInterval>

  constructor(
    private readonly input: {
      userDataPath: string
      targetId: string
      serverUrl: string
      userId: string
      userName: string
      userAvatar: string
      session: Session
      token: string | ((previousToken?: string) => Promise<string>)
      onSyncStateChange: (event: AccountDataSyncEvent) => void
      onDataChanged: (event: AccountDataChangedEvent) => void
      onConversationPresenceChanged: (event: ConversationPresenceEvent) => void
      onIncomingMessage: (event: IncomingMessageNotification) => void
      onMediaProgress: (event: MediaDownloadProgress) => void
      isDesktopActive?: () => boolean
    },
  ) {
    this.syncState = { targetId: input.targetId, state: "loading", phase: "connecting", revision: 0 }
  }

  private syncState: AccountDataSyncEvent

  getSyncState() {
    return this.syncState
  }

  retryRealtime() {
    this.realtimeManager?.retry()
  }

  initialize(): Promise<void> {
    if (this.closed) return Promise.reject(new AuthFailure("account_closed", "账号数据已关闭"))
    if (this.initialized) return Promise.resolve()
    this.initialization ??= this.initializeOnce()
    return this.initialization
  }

  async refreshAll() {
    this.assertInitialized()
    await this.synchronize()
  }

  async getProfile() {
    this.assertInitialized()
    return this.acceptProfile(this.client!.get("/api/client/me"))
  }

  async updateProfile(input: Omit<UpdateProfileInput, "targetId">) {
    this.assertInitialized()
    if (input?.nickname === undefined && input?.avatar === undefined) {
      throw new AuthFailure("invalid_profile", "请选择需要修改的资料")
    }
    if (
      input.nickname !== undefined &&
      (typeof input.nickname !== "string" || input.nickname.length > 256)
    ) {
      throw new AuthFailure("invalid_profile", "昵称不能超过 256 个字符")
    }
    if (
      input.avatar !== undefined &&
      (typeof input.avatar !== "string" ||
        !/^\/assets\/avatars\/builtin\/(0[1-9]|[1-5][0-9]|6[0-4])\.webp$/.test(input.avatar))
    ) {
      throw new AuthFailure("invalid_avatar", "请选择系统头像")
    }
    return this.acceptProfile(
      this.client!.patch("/api/client/me", {
        ...(input.nickname !== undefined ? { nickname: input.nickname.trim() } : {}),
        ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
      }),
    )
  }

  async uploadProfileAvatar(bytes: ArrayBuffer) {
    this.assertInitialized()
    if (!isValidAvatarUpload(bytes)) {
      throw new AuthFailure("invalid_avatar", "请选择不超过 1MiB 的 WebP 头像")
    }
    return this.acceptProfile(
      this.client!.postFile(
        "/api/client/me/avatar",
        {},
        { bytes, name: "avatar.webp", contentType: "image/webp" },
      ),
    )
  }

  private async acceptProfile(request: Promise<unknown>): Promise<AuthUser> {
    const user = parseUser(await request)
    if (user.id !== this.input.userId) {
      throw new AuthFailure("invalid_response", "账号资料不匹配")
    }
    const name = user.nickname?.trim() || user.name
    this.input.userName = name
    this.input.userAvatar = user.avatar
    if (this.currentUserAvatar) {
      const avatarChanged = this.currentUserAvatar.avatarUrl !== user.avatar
      this.currentUserAvatar.name = name
      this.currentUserAvatar.avatarUrl = user.avatar
      if (avatarChanged) {
        await this.avatarManager!.invalidate("user", user.id)
        this.notifyChanged(["contacts"], [], { type: "user", id: user.id })
      }
    }
    return user
  }

  searchLocal(input: Omit<LocalSearchInput, "targetId">) {
    this.assertInitialized()
    return this.searchManager!.search(input)
  }

  listConversations(selectedConversationId: string | null = null): DesktopConversation[] {
    this.assertInitialized()
    return this.conversationManager!.listConversations(selectedConversationId)
  }

  async refreshGroupProfile(conversationId: string) {
    this.assertInitialized()
    const payload = this.database!.getConversationPayload(conversationId)
    if (!isRecord(payload)) return null
    const groupId =
      payload.type === "group"
        ? conversationId
        : payload.type === "topic" &&
            isRecord(payload.topic) &&
            payload.topic.parent_conversation_type === "group"
          ? payload.topic.parent_conversation_id
          : null
    if (typeof groupId === "string") await this.entitySync!.refreshGroup(groupId)
    return null
  }

  async openTopicConversation(conversationId: string) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.openTopicConversation(conversationId)
    this.notifyChanged(["conversations", "messages"], [conversationId])
    return conversation
  }

  async markConversationRead(conversationId: string, upToSeq: number) {
    this.assertInitialized()
    await this.conversationManager!.markRead(conversationId, upToSeq)
    return null
  }

  listLocalTopics(conversationId: string, offset: number, keyword: string) {
    this.assertInitialized()
    return this.conversationManager!.listLocalTopics(conversationId, offset, keyword)
  }

  listLocalAttachments(conversationId: string, offset: number, keyword: string) {
    this.assertInitialized()
    return this.conversationManager!.listLocalAttachments(conversationId, offset, keyword)
  }

  getConversationInfo(conversationId: string) {
    this.assertInitialized()
    return this.conversationManager!.getConversationInfo(conversationId)
  }

  async addGroupMembers(input: { conversationId: string; memberIds: string[]; appIds: string[] }) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.addGroupMembers(input)
    this.notifyChanged(["conversations", "messages"], [input.conversationId])
    return conversation
  }

  async uploadGroupAvatar(conversationId: string, bytes: ArrayBuffer) {
    this.assertInitialized()
    const { conversation, avatarUrl } = await this.conversationManager!.uploadGroupAvatar(
      conversationId,
      bytes,
    )
    this.contactManager!.updateGroupAvatarDescriptor(conversationId, avatarUrl)
    await this.avatarManager!.invalidate("group", conversationId)
    this.notifyChanged(["contacts", "conversations", "messages"], [conversationId])
    return conversation
  }

  async manageGroup(input: ManageGroupInput) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.manageGroup(input)
    this.notifyChanged(["conversations", "messages"], [input.conversationId])
    return conversation
  }

  listBindableProjects() {
    this.assertInitialized()
    return this.projectManager!.listBindableProjects()
  }

  listProjects() {
    this.assertInitialized()
    return this.projectManager!.listProjects()
  }

  createProject(input: Parameters<ProjectManager["create"]>[0]) {
    this.assertInitialized()
    return this.projectManager!.create(input)
  }

  listProjectTasks(input: Parameters<ProjectTaskManager["list"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.list(input)
  }

  getProjectTask(input: Parameters<ProjectTaskManager["get"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.get(input)
  }

  createProjectTask(input: Parameters<ProjectTaskManager["create"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.create(input)
  }

  updateProjectTask(input: Parameters<ProjectTaskManager["update"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.update(input)
  }

  deleteProjectTask(input: Parameters<ProjectTaskManager["delete"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.delete(input)
  }

  listProjectMembers(input: Parameters<ProjectTaskManager["listMembers"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.listMembers(input)
  }

  listProjectTaskAssignees(input: Parameters<ProjectTaskManager["listAssignees"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.listAssignees(input)
  }

  listProjectTaskActivities(input: Parameters<ProjectTaskManager["listActivities"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.listActivities(input)
  }

  addProjectTaskComment(input: Parameters<ProjectTaskManager["addComment"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.addComment(input)
  }

  uploadProjectTaskImage(input: Parameters<ProjectTaskManager["uploadImage"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.uploadImage(input)
  }

  readProjectTaskImage(input: Parameters<ProjectTaskManager["readImage"]>[0]) {
    this.assertInitialized()
    return this.projectTaskManager!.readImage(input)
  }

  async bindConversationProject(conversationId: string, projectId: string) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.bindConversationProject(
      conversationId,
      projectId,
    )
    this.notifyChanged(["conversations"], [conversationId])
    return conversation
  }

  async archiveTopic(conversationId: string) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.archiveTopic(conversationId)
    this.notifyChanged(["conversations"], [conversationId])
    return conversation
  }

  async createGroupConversation(input: CreateGroupConversationInput) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.createGroupConversation(input)
    this.notifyChanged(["conversations"], [conversation.id])
    return conversation
  }

  async setConversationPinned(conversationId: string, pinned: boolean) {
    this.assertInitialized()
    const conversations = await this.conversationManager!.setConversationPinned(
      conversationId,
      pinned,
    )
    this.notifyChanged(["conversations"], [conversationId])
    return conversations
  }

  async setConversationMuted(conversationId: string, muted: boolean) {
    this.assertInitialized()
    const conversations = await this.conversationManager!.setConversationMuted(
      conversationId,
      muted,
    )
    this.notifyChanged(["conversations"], [conversationId])
    return conversations
  }

  async dismissConversation(conversationId: string) {
    this.assertInitialized()
    const conversations = await this.conversationManager!.dismissConversation(conversationId)
    this.notifyChanged(["conversations"], [conversationId])
    return conversations
  }

  getLocalMessageContext(conversationId: string, messageId: string) {
    this.assertInitialized()
    return this.conversationManager!.getLocalMessageContext(conversationId, messageId)
  }

  listLocalMessagesAfter(conversationId: string, afterSeq: number) {
    this.assertInitialized()
    return this.conversationManager!.listLocalMessagesAfter(conversationId, afterSeq)
  }

  async listMessages(conversationId: string, latestLimit: number): Promise<DesktopMessage[]> {
    this.assertInitialized()
    try {
      await this.conversationManager!.ensureLatestOnOpen(conversationId)
    } catch (error) {
      if (!(error instanceof AuthFailure && (error.code === "network" || error.code === "timeout")))
        throw error
    }
    return this.conversationManager!.listMessages(conversationId, latestLimit)
  }

  loadBeforeMessages(
    conversationId: string,
    beforeSeq: number,
    loadedCount: number,
  ): Promise<DesktopMessagePage> {
    this.assertInitialized()
    return this.conversationManager!.loadBeforeMessages(conversationId, beforeSeq, loadedCount)
  }

  sendTextMessage(
    conversationId: string,
    content: string,
    bodyType: "text" | "markdown" | "link",
    replyToMessageId?: string,
  ) {
    this.assertInitialized()
    return this.conversationManager!.sendTextMessage(
      conversationId,
      content,
      bodyType,
      replyToMessageId,
    )
  }

  async sendRichMessage(input: Omit<SendRichMessageInput, "targetId">) {
    this.assertInitialized()
    const messages = await this.conversationManager!.sendRichMessage(input)
    this.notifyChanged(["messages", "conversations"], [input.conversationId])
    return messages
  }

  sendFileMessage(
    conversationId: string,
    file: { path: string; name: string; sizeBytes: number; temporary?: boolean },
    replyToMessageId?: string,
  ) {
    this.assertInitialized()
    return this.conversationManager!.sendFileMessage(conversationId, file, replyToMessageId)
  }

  sendImageMessage(
    conversationId: string,
    image: {
      path: string
      name: string
      sizeBytes: number
      contentType: "image/webp" | "image/png"
      width: number
      height: number
      caption: string
      replyToMessageId?: string
    },
  ) {
    this.assertInitialized()
    return this.conversationManager!.sendImageMessage(conversationId, image)
  }

  sendVideoMessage(
    conversationId: string,
    video: {
      path: string
      name: string
      sizeBytes: number
      contentType: "video/mp4" | "video/webm"
      temporary?: boolean
      caption: string
      replyToMessageId?: string
    },
  ) {
    this.assertInitialized()
    return this.conversationManager!.sendVideoMessage(conversationId, video)
  }

  readOutgoingMedia(clientMessageId: string, range?: string) {
    this.assertInitialized()
    return this.conversationManager!.readOutgoingMedia(clientMessageId, range)
  }

  getOutgoingMedia(clientMessageId: string) {
    this.assertInitialized()
    return this.conversationManager!.getOutgoingMedia(clientMessageId)
  }

  retryMessage(conversationId: string, clientMessageId: string) {
    this.assertInitialized()
    return this.conversationManager!.retryMessage(conversationId, clientMessageId)
  }

  async forwardMessages(input: ForwardMessagesInput) {
    this.assertInitialized()
    const result = await this.conversationManager!.forwardMessages(input)
    const changed = result.results
      .filter((target) => target.status === "sent")
      .map((target) => target.conversationId)
    if (changed.length > 0) this.notifyChanged(["messages", "conversations"], changed)
    return result
  }

  async createMessageTopic(conversationId: string, messageId: string) {
    this.assertInitialized()
    const result = await this.conversationManager!.createMessageTopic(conversationId, messageId)
    this.notifyChanged(["messages", "conversations"], [conversationId, result.conversation.id])
    return result
  }

  async revokeMessage(conversationId: string, messageId: string) {
    this.assertInitialized()
    const messages = await this.conversationManager!.revokeMessage(conversationId, messageId)
    this.notifyChanged(["messages", "conversations"], [conversationId])
    return messages
  }

  async sendConversationStatus(conversationId: string) {
    this.assertInitialized()
    const conversation = this.conversationManager!.listConversations().find(
      (candidate) => candidate.id === conversationId,
    )
    if (
      !conversation ||
      (conversation.type !== "direct" && conversation.type !== "app") ||
      conversation.canSend === false
    ) {
      throw new AuthFailure("unsupported_conversation_status", "当前对话不支持输入状态")
    }
    await this.realtimeManager!.sendRequest("conversation.status", {
      conversation_id: conversationId,
      status: "正在输入",
    })
  }

  listMessageReactionUsers(input: Omit<MessageReactionUsersInput, "targetId">) {
    this.assertInitialized()
    return this.conversationManager!.listMessageReactionUsers(input)
  }

  async setMessageReaction(input: Omit<SetMessageReactionInput, "targetId">) {
    this.assertInitialized()
    const messages = await this.conversationManager!.setMessageReaction(input)
    this.notifyChanged(["messages"], [input.conversationId])
    return messages
  }

  async submitChoiceResponse(input: Omit<SubmitChoiceResponseInput, "targetId">) {
    this.assertInitialized()
    const messages = await this.conversationManager!.submitChoiceResponse(input)
    this.notifyChanged(["messages"], [input.conversationId])
    return messages
  }

  async ensureMediaCached(request: MediaCacheRequest): Promise<CachedMedia> {
    this.assertInitialized()
    return this.mediaManager!.ensureCached(request)
  }

  async checkMediaCached(request: MediaCacheRequest): Promise<CachedMedia | null> {
    this.assertInitialized()
    return this.mediaManager!.checkCached(request)
  }

  async getCachedMedia(cacheKey: string): Promise<CachedMedia> {
    this.assertInitialized()
    return this.mediaManager!.getCached(cacheKey)
  }

  async getCachedMediaResource(cacheKey: string) {
    this.assertInitialized()
    return this.mediaManager!.getCachedResource(cacheKey)
  }

  async readCachedMedia(cacheKey: string, range?: string): Promise<Response> {
    this.assertInitialized()
    return this.mediaManager!.createResourceResponse(cacheKey, range)
  }

  async fetchTemporaryFile(
    fileId: string,
    range?: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    this.assertInitialized()
    if (!fileId || fileId.length > 128) {
      throw new AuthFailure("invalid_file_id", "文件标识不正确")
    }
    const data = await this.client!.post("/api/client/temporary-files/read-urls", {
      file_ids: [fileId],
    })
    if (!data || typeof data !== "object" || !Array.isArray((data as { urls?: unknown }).urls)) {
      throw new AuthFailure("invalid_response", "文件访问地址响应格式不正确")
    }
    const value = (data as { urls: unknown[] }).urls[0]
    if (
      !value ||
      typeof value !== "object" ||
      typeof (value as { url?: unknown }).url !== "string"
    ) {
      throw new AuthFailure("invalid_response", "文件访问地址响应格式不正确")
    }
    const url = new URL((value as { url: string }).url, `${this.input.serverUrl}/`)
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new AuthFailure("invalid_response", "文件访问地址格式不正确")
    }
    return this.input.session.fetch(url.toString(), {
      headers: range ? { Range: range } : undefined,
      credentials: "omit",
      signal,
    })
  }

  resolveUserNames(userIds: string[]) {
    this.assertInitialized()
    return this.contactManager!.resolveUserNames(userIds)
  }

  async resolveContact(input: { type: "user" | "app" | "group"; id: string }) {
    this.assertInitialized()
    let entity
    try {
      entity = parseContactLink(contactLink(input))
    } catch {
      /* Validated below. */
    }
    if (!entity) throw new AuthFailure("invalid_contact", "名片目标格式不正确")
    return this.contactManager!.resolveProfile(entity)
  }

  getContacts(): DesktopContactDirectory {
    this.assertInitialized()
    return this.contactManager!.getDirectory()
  }

  async refreshContacts() {
    this.assertInitialized()
    const directory = await this.contactManager!.refreshAndGetDirectory()
    this.notifyChanged(["contacts"], [])
    return directory
  }

  searchContactUsers(query: string) {
    this.assertInitialized()
    return this.contactManager!.searchUsers(query)
  }

  listFriendRequests(input: FriendRequestListInput) {
    this.assertInitialized()
    return this.contactManager!.listFriendRequests(input.direction)
  }

  async mutateFriendRequest(action: "create" | "accept" | "reject" | "cancel", id: string) {
    this.assertInitialized()
    const manager = this.contactManager!
    const request =
      action === "create"
        ? await manager.createFriendRequest(id)
        : action === "accept"
          ? await manager.acceptFriendRequest(id)
          : action === "reject"
            ? await manager.rejectFriendRequest(id)
            : await manager.cancelFriendRequest(id)
    if (action === "create" || action === "accept") await manager.refresh()
    this.notifyChanged(["contacts"], [])
    return request
  }

  async deleteFriend(userId: string) {
    this.assertInitialized()
    await this.contactManager!.deleteFriend(userId)
    this.notifyChanged(["contacts"], [])
  }

  async openContactConversation(input: Omit<OpenContactConversationInput, "targetId">) {
    this.assertInitialized()
    const conversation = await this.conversationManager!.openContactConversation(input)
    this.notifyChanged(["conversations"], [conversation.id])
    return conversation
  }

  async createClientApp(input: SaveClientAppInput) {
    this.assertInitialized()
    const result = await this.clientAppManager!.create(input)
    this.notifyChanged(["contacts"], [])
    return result
  }

  getClientApp(appId: string) {
    this.assertInitialized()
    return this.clientAppManager!.get(appId)
  }

  async updateClientApp(input: UpdateClientAppInput) {
    this.assertInitialized()
    const result = await this.clientAppManager!.update(input)
    this.notifyChanged(["contacts"], [])
    return result
  }

  async deleteClientApp(appId: string) {
    this.assertInitialized()
    await this.clientAppManager!.delete(appId)
    this.notifyChanged(["contacts", "conversations"], [])
  }

  regenerateClientAppSecret(appId: string) {
    this.assertInitialized()
    return this.clientAppManager!.regenerateSecret(appId)
  }

  async uploadClientAppAvatar(
    appId: string,
    file: { path: string; name: string; contentType: string },
  ) {
    this.assertInitialized()
    const app = await this.clientAppManager!.uploadAvatar(appId, file)
    this.notifyChanged(["contacts"], [])
    return app
  }

  async getAvatar(request: Omit<AvatarRequest, "targetId">): Promise<AvatarResult> {
    this.assertInitialized()
    const result = await this.avatarManager!.getAvatar(request)
    if (
      request.refresh &&
      !request.cacheOnly &&
      (request.type === "user" || request.type === "group")
    ) {
      this.notifyChanged([], [], { type: request.type, id: request.id })
    }
    return result
  }

  async invalidateAvatar(type: AvatarRequest["type"], entityId: string) {
    this.assertInitialized()
    await this.avatarManager!.invalidate(type, entityId)
  }

  async readAvatarResource(resourceKey: string): Promise<AvatarResource> {
    this.assertInitialized()
    return this.avatarManager!.readResource(resourceKey)
  }

  getAvatarResourceFilePath(resourceKey: string): string {
    this.assertInitialized()
    return this.avatarManager!.getResourceFilePath(resourceKey)
  }

  refreshPushPresence() {
    this.pushPresence?.report(
      this.initialized && this.realtimeReady && (this.input.isDesktopActive?.() ?? false),
    )
  }

  close() {
    if (this.closed) return
    clearInterval(this.pushPresenceTimer)
    this.pushPresence?.stop()
    this.pushPresence = undefined
    this.closed = true
    this.initialized = false
    this.realtimeManager?.close()
    this.realtimeManager = undefined
    this.entitySync?.dispose()
    this.entitySync = undefined
    this.mediaManager?.close()
    this.mediaManager = undefined
    this.searchManager = undefined
    this.conversationManager?.close()
    this.conversationManager = undefined
    this.contactManager = undefined
    this.clientAppManager = undefined
    this.projectManager = undefined
    this.projectTaskManager = undefined
    this.avatarManager?.close()
    this.avatarManager = undefined
    this.database?.close()
    this.database = undefined
    this.client = undefined
  }

  private async initializeOnce() {
    try {
      const accountKey = createHash("sha256")
        .update(this.input.serverUrl)
        .update("\0")
        .update(this.input.userId)
        .digest("hex")
      const accountDirectory = path.join(this.input.userDataPath, "accounts", accountKey)
      await mkdir(accountDirectory, { recursive: true })
      this.database = new AccountDatabase(path.join(accountDirectory, "chat.sqlite"))
      const client = new AuthenticatedClient(
        this.input.serverUrl,
        this.input.session,
        this.input.token,
      )
      this.client = client
      this.conversationManager = new ConversationManager(
        this.database,
        client,
        this.input.userId,
        this.input.userName,
        (conversationId, failure) =>
          this.notifyChanged(["conversations", "messages"], [conversationId], undefined, failure),
        (conversationId) => this.notifyChanged(["conversations"], [conversationId]),
      )
      this.contactManager = new ContactManager(this.database, client)
      this.searchManager = new SearchManager(this.database)
      this.clientAppManager = new ClientAppManager(client, this.contactManager)
      const currentUserAvatar = {
        type: "user" as const,
        id: this.input.userId,
        name: this.input.userName,
        avatarUrl: this.input.userAvatar,
      }
      this.currentUserAvatar = currentUserAvatar
      this.projectManager = new ProjectManager(client, this.contactManager, currentUserAvatar)
      this.projectTaskManager = new ProjectTaskManager(client)
      this.mediaManager = new MediaManager(
        accountDirectory,
        `${this.input.serverUrl}\0${this.input.userId}`,
        this.database,
        (fileId, signal) => this.fetchTemporaryFile(fileId, undefined, signal),
        this.input.onMediaProgress,
      )
      await this.mediaManager.initialize()
      this.avatarManager = new AvatarManager(
        accountDirectory,
        this.input.serverUrl,
        this.database,
        client,
        this.conversationManager,
        this.contactManager,
        this.projectManager,
        currentUserAvatar,
        (changes) => {
          if (!this.closed) this.notifyChanged([], [], changes)
        },
      )
      const groupCache = new GroupProfileSyncCache({
        read: async (ids) => this.database!.getGroupProfileSyncStates(ids),
        write: async (ids, at) => {
          this.database!.markGroupProfilesSynced(ids, at)
        },
        remove: async (ids) => {
          this.database!.invalidateGroupProfiles(ids)
        },
        isCurrent: () => !this.closed,
        onError: (error) => {
          if (!this.closed) console.warn("更新群资料缓存失败", error)
        },
      })
      this.entitySync = createDesktopEntitySync({
        groupCache,
        database: this.database,
        contacts: this.contactManager,
        conversations: this.conversationManager,
        avatars: this.avatarManager,
        currentUser: currentUserAvatar,
        isCurrent: () => !this.closed,
        onChanged: (ids, avatars) =>
          this.notifyChanged(["contacts", "conversations", "messages"], ids, avatars),
        onError: (error) => {
          if (!this.closed) console.warn("同步实体资料失败", error)
        },
      })
      const credential = this.input.token
      this.realtimeManager = new RealtimeManager({
        serverUrl: this.input.serverUrl,
        token:
          typeof credential === "string"
            ? credential
            : (previousToken) => credential(previousToken),
        synchronize: () => this.synchronize(),
        applyPresenceEvent: (event) => this.applyPresenceEvent(event),
        applyEvent: (event) => this.applyRealtimeEvent(event),
        onStateChange: (state, details) => {
          this.realtimeReady = state === "ready"
          this.refreshPushPresence()
          this.syncState = {
            targetId: this.input.targetId,
            state,
            ...details,
            revision: (this.syncState.revision ?? 0) + 1,
          }
          this.input.onSyncStateChange(this.syncState)
        },
      })
      this.initialConversations = this.database.hasConversationSnapshot()
        ? Promise.resolve()
        : this.conversationManager.refreshSnapshot().then(() => undefined)
      const online = this.realtimeManager.start()
      void online.catch((error) => {
        if (!this.closed) console.warn("后台同步账号数据失败", error)
      })
      await this.initialConversations
      if (this.closed) throw new AuthFailure("account_closed", "账号数据已关闭")
      this.initialized = true
      if (this.input.isDesktopActive) {
        this.pushPresence = createPushPresenceReporter((foreground) =>
          client.put("/api/client/push/presence", { platform: "desktop", foreground }),
        )
        this.refreshPushPresence()
        this.pushPresenceTimer = setInterval(
          () => this.refreshPushPresence(),
          PUSH_PRESENCE_HEARTBEAT_MS,
        )
        this.pushPresenceTimer.unref()
      }
    } catch (error) {
      this.close()
      if (error instanceof AuthFailure) throw error
      throw new AuthFailure("account_initialization", "无法初始化本地账号数据")
    }
  }

  private async synchronize() {
    const results = await Promise.allSettled([
      (async () => {
        // A connection always gets a post-subscription snapshot, after any initial HTTP load.
        await this.initialConversations
        if (this.closed) return
        const snapshot = await this.conversationManager!.refreshSnapshot()
        if (this.closed) return
        this.notifyChanged(["conversations"], [])
        await this.conversationManager!.synchronizeMessages(snapshot)
      })(),
      this.entitySync!.reconcile(),
    ])
    const failure = results.find((result) => result.status === "rejected")
    if (this.closed) throw new AuthFailure("account_closed", "账号数据已关闭")
    // 部分任务失败不撤销其他任务已落库的数据，也不能漏掉它们的变更通知。
    this.notifyChanged(["conversations", "messages", "contacts"], [])
    if (failure?.status === "rejected") throw failure.reason
  }

  private applyPresenceEvent(event: RealtimeEvent) {
    if (this.closed) return
    const presenceEvent = parseConversationPresenceEvent(
      this.input.targetId,
      event.name,
      event.payload,
    )
    if (event.name === "conversation.status" && !presenceEvent) {
      throw new AuthFailure("invalid_realtime_event", "输入状态推送格式不正确")
    }
    if (presenceEvent) this.input.onConversationPresenceChanged(presenceEvent)
  }

  private async applyRealtimeEvent(event: RealtimeEvent) {
    if (this.entitySync?.notify(event.name, event.payload)) return
    if (event.name === "conversation.removed")
      this.entitySync?.forget(conversationIdFromEvent(event.payload))
    if (event.name === "conversation.status") return

    const conversationChange = await this.conversationManager!.applyRealtimeEvent(
      event.name,
      event.payload,
    )
    if (this.closed) return
    if (conversationChange) {
      const domains: AccountDataDomain[] = ["conversations"]
      if (conversationChange.messages) domains.push("messages")
      this.notifyChanged(domains, conversationChange.conversationIds)
      if (conversationChange.notification) {
        const { message, muted } = conversationChange.notification
        let members: DesktopConversationMember[] | undefined
        const details = incomingMessageNotification(
          message,
          this.input.userId,
          muted,
          this.contactManager?.resolveDisplayName(message.senderType, message.senderId),
          (target) => {
            if (target.type === "all") return undefined
            if (!members) {
              const payload = this.database?.getConversationPayload(message.conversationId)
              members = parseConversationMembers(payload)
              const parentId = parseConversationTopic(payload)?.parentConversationId
              if (parentId) {
                members.push(
                  ...parseConversationMembers(this.database?.getConversationPayload(parentId)),
                )
              }
            }
            const member = members.find(
              (item) => item.type === target.type && item.id.toLowerCase() === target.id,
            )
            const memberName =
              member?.type === "app" ? member.name : member?.nickname || member?.name
            return (
              (memberName?.toLowerCase() !== target.id ? memberName : undefined) ||
              this.contactManager?.resolveDisplayName(target.type, target.id) ||
              (target.type === "user" && target.id === this.input.userId.toLowerCase()
                ? this.input.userName
                : undefined)
            )
          },
        )
        if (details) {
          this.input.onIncomingMessage({
            targetId: this.input.targetId,
            conversationId: message.conversationId,
            messageId: message.id,
            ...details,
          })
        }
      }
      return
    }
    if (await this.contactManager!.applyRealtimeEvent(event.name, event.payload)) {
      if (this.closed) return
      this.notifyChanged(["contacts"], [])
    }
  }

  private notifyChanged(
    domains: AccountDataDomain[],
    conversationIds: string[],
    avatarChange?:
      | AccountDataChangedEvent["avatarChange"]
      | AccountDataChangedEvent["avatarChanges"],
    messageSendFailure?: AccountDataChangedEvent["messageSendFailure"],
  ) {
    this.revision += 1
    this.input.onDataChanged({
      targetId: this.input.targetId,
      revision: this.revision,
      domains,
      conversationIds,
      ...(messageSendFailure ? { messageSendFailure } : {}),
      ...(Array.isArray(avatarChange)
        ? {
            avatarChanges: avatarChange,
            ...(avatarChange.length === 1 ? { avatarChange: avatarChange[0] } : {}),
          }
        : avatarChange
          ? { avatarChange }
          : {}),
    })
  }

  private assertInitialized() {
    if (!this.initialized || this.closed) {
      throw new AuthFailure("account_not_ready", "账号数据尚未初始化")
    }
  }
}
