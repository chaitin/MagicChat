import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import type { DesktopMessage, DesktopMessageReplyTarget, MessageSendFailure } from "../../shared/account-data"
import { AuthFailure, isRecord } from "../../shared/auth"
import { normalizeSingleLinkMessageURL } from "../../shared/message-link"
import { createLocalFileResponse } from "../local-file-response"
import { matchesFile, removeTemporaryMedia } from "../message-files/file-identity"
import { AccountDatabase } from "./account-database"
import { AuthenticatedClient } from "./authenticated-client"
import { parseMessage } from "./conversation-parser"
import { createOutgoingTextMessageRequest } from "./outgoing-message-payload"
import { messageSendErrorMessage } from "./message-send-error"

export class OutgoingMessageService {
  private readonly sending = new Set<string>()
  private closed = false

  constructor(
    private readonly database: AccountDatabase,
    private readonly client: AuthenticatedClient,
    private readonly currentUserId: string,
    private readonly currentUserName: string,
    private readonly onMessagesChanged: (
      conversationId: string,
      failure?: MessageSendFailure,
    ) => void,
  ) {}

  sendTextMessage(
    conversationId: string,
    content: string,
    bodyType: "text" | "markdown" | "link",
    replyToMessageId?: string,
  ): DesktopMessage[] {
    this.assertConversationId(conversationId)
    const normalized =
      bodyType === "link" ? (normalizeSingleLinkMessageURL(content) ?? "") : content.trim()
    if (!normalized || normalized.length > 100_000) {
      throw new AuthFailure("invalid_message_content", "消息内容不正确")
    }
    if (bodyType !== "text" && bodyType !== "markdown" && bodyType !== "link") {
      throw new AuthFailure("invalid_message_type", "消息类型不正确")
    }
    const replyTo = this.resolveReplyTarget(conversationId, replyToMessageId)
    const clientMessageId = randomUUID()
    this.database.createOptimisticMessage({
      conversationId,
      clientMessageId,
      content: normalized,
      bodyType,
      senderId: this.currentUserId,
      senderName: this.currentUserName,
      replyTo,
    })
    this.onMessagesChanged(conversationId)
    this.deliverMessage(conversationId, clientMessageId, normalized, bodyType, replyTo?.id)
    return this.database.listMessages(conversationId, this.currentUserId)
  }

  sendFileMessage(
    conversationId: string,
    file: { path: string; name: string; sizeBytes: number; temporary?: boolean },
    replyToMessageId?: string,
  ): DesktopMessage[] {
    this.assertConversationId(conversationId)
    if (
      !file.path ||
      !file.name ||
      file.name.length > 255 ||
      !Number.isSafeInteger(file.sizeBytes) ||
      file.sizeBytes <= 0 ||
      file.sizeBytes > 500 * 1024 * 1024
    ) {
      throw new AuthFailure("invalid_file", "文件不符合发送要求")
    }
    const replyTo = this.resolveReplyTarget(conversationId, replyToMessageId)
    const clientMessageId = randomUUID()
    this.database.createOptimisticFileMessage({
      conversationId,
      clientMessageId,
      filePath: file.path,
      name: file.name,
      sizeBytes: file.sizeBytes,
      temporary: file.temporary,
      senderId: this.currentUserId,
      senderName: this.currentUserName,
      replyTo,
    })
    this.onMessagesChanged(conversationId)
    this.deliverFileMessage(
      conversationId,
      clientMessageId,
      file,
      file.temporary === true,
      replyTo?.id,
    )
    return this.database.listMessages(conversationId, this.currentUserId)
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
  ): DesktopMessage[] {
    this.assertConversationId(conversationId)
    const caption = this.normalizeCaption(image.caption)
    if (
      !image.path ||
      !image.name ||
      image.name.length > 255 ||
      /[\\/]/.test(image.name) ||
      image.sizeBytes <= 0 ||
      image.sizeBytes > 2 * 1024 * 1024 ||
      !["image/webp", "image/png"].includes(image.contentType) ||
      !Number.isSafeInteger(image.width) ||
      !Number.isSafeInteger(image.height) ||
      image.width <= 0 ||
      image.height <= 0 ||
      image.width > 1920 ||
      image.height > 1920
    ) {
      throw new AuthFailure("invalid_image", "图片不符合发送要求")
    }
    const replyTo = this.resolveReplyTarget(conversationId, image.replyToMessageId)
    const clientMessageId = randomUUID()
    this.database.createOptimisticImageMessage({
      conversationId,
      clientMessageId,
      ...image,
      filePath: image.path,
      caption,
      senderId: this.currentUserId,
      senderName: this.currentUserName,
      replyTo,
    })
    this.onMessagesChanged(conversationId)
    this.deliverMediaMessage(
      "image",
      conversationId,
      clientMessageId,
      image,
      caption,
      true,
      replyTo?.id,
    )
    return this.database.listMessages(conversationId, this.currentUserId)
  }

  sendVideoMessage(
    conversationId: string,
    video: {
      path: string
      localFileIdentity?: string
      name: string
      sizeBytes: number
      contentType: "video/mp4" | "video/webm"
      temporary?: boolean
      caption: string
      replyToMessageId?: string
    },
  ): DesktopMessage[] {
    this.assertConversationId(conversationId)
    const caption = this.normalizeCaption(video.caption)
    if (
      !video.path ||
      !video.name ||
      video.name.length > 255 ||
      /[\\/]/.test(video.name) ||
      video.sizeBytes <= 0 ||
      video.sizeBytes > 100 * 1024 * 1024 ||
      !["video/mp4", "video/webm"].includes(video.contentType)
    ) {
      throw new AuthFailure("invalid_video", "视频不符合发送要求")
    }
    const replyTo = this.resolveReplyTarget(conversationId, video.replyToMessageId)
    const clientMessageId = randomUUID()
    this.database.createOptimisticVideoMessage({
      conversationId,
      clientMessageId,
      ...video,
      filePath: video.path,
      caption,
      senderId: this.currentUserId,
      senderName: this.currentUserName,
      replyTo,
    })
    this.onMessagesChanged(conversationId)
    this.deliverMediaMessage(
      "video",
      conversationId,
      clientMessageId,
      video,
      caption,
      video.temporary === true,
      replyTo?.id,
    )
    return this.database.listMessages(conversationId, this.currentUserId)
  }

  async readOutgoingMedia(clientMessageId: string, range?: string) {
    const media = await this.getOutgoingMedia(clientMessageId)
    return createLocalFileResponse(media.filePath, media.sizeBytes, media.contentType, range)
  }

  async getOutgoingMedia(clientMessageId: string) {
    const media = this.database.getOutgoingMedia(clientMessageId)
    if (
      !media ||
      (media.localFileIdentity !== undefined &&
        !(await matchesFile(media.filePath, media.localFileIdentity)))
    ) {
      throw new AuthFailure("media_not_found", "待发送媒体不存在或已变化")
    }
    return media
  }

  retryMessage(conversationId: string, clientMessageId: string): DesktopMessage[] {
    this.assertConversationId(conversationId)
    if (!clientMessageId || clientMessageId.length > 128) {
      throw new AuthFailure("invalid_client_message", "待发送消息不存在")
    }
    const message = this.database.getOutgoingMessage(conversationId, clientMessageId)
    if (!message) throw new AuthFailure("message_not_found", "待发送消息不存在")
    if (!this.database.setOutgoingMessageStatus(conversationId, clientMessageId, "sending")) {
      throw new AuthFailure("message_not_found", "待发送消息不存在")
    }
    this.onMessagesChanged(conversationId)
    if (message.bodyType === "file") {
      this.deliverFileMessage(
        conversationId,
        clientMessageId,
        {
          path: message.filePath,
          name: message.name,
          sizeBytes: message.sizeBytes,
        },
        message.temporary,
        message.replyToMessageId,
      )
    } else if (message.bodyType === "image" || message.bodyType === "video") {
      this.deliverMediaMessage(
        message.bodyType,
        conversationId,
        clientMessageId,
        {
          path: message.filePath,
          name: message.name,
          sizeBytes: message.sizeBytes,
          contentType: message.contentType,
          localFileIdentity: message.localFileIdentity,
        },
        message.caption,
        message.temporary,
        message.replyToMessageId,
      )
    } else if (
      (message.bodyType === "text" ||
        message.bodyType === "markdown" ||
        message.bodyType === "link") &&
      typeof message.content === "string"
    ) {
      this.deliverMessage(
        conversationId,
        clientMessageId,
        message.content,
        message.bodyType,
        message.replyToMessageId,
      )
    } else {
      throw new AuthFailure("message_not_found", "待发送消息不存在")
    }
    return this.database.listMessages(conversationId, this.currentUserId)
  }

  close() {
    this.closed = true
    this.sending.clear()
  }

  private deliverMessage(
    conversationId: string,
    clientMessageId: string,
    content: string,
    bodyType: "text" | "markdown" | "link",
    replyToMessageId?: string,
  ) {
    if (this.closed || this.sending.has(clientMessageId)) return
    this.sending.add(clientMessageId)
    void this.client
      .post(
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
        createOutgoingTextMessageRequest({
          clientMessageId,
          content,
          bodyType,
          replyToMessageId,
        }),
      )
      .then((data) => {
        if (this.closed || !isRecord(data) || !isRecord(data.message)) {
          if (!this.closed) throw new AuthFailure("invalid_response", "发送消息响应格式不正确")
          return
        }
        this.database.upsertMessages([parseMessage(data.message, conversationId)])
        this.onMessagesChanged(conversationId)
      })
      .catch((error: unknown) => this.failMessage(conversationId, clientMessageId, error))
      .finally(() => {
        this.sending.delete(clientMessageId)
      })
  }

  private resolveReplyTarget(
    conversationId: string,
    replyToMessageId?: string,
  ): DesktopMessageReplyTarget | undefined {
    if (replyToMessageId === undefined) return undefined
    if (!replyToMessageId || replyToMessageId.length > 128) {
      throw new AuthFailure("invalid_reply_message", "回复的消息不正确")
    }
    const message = this.database
      .listMessages(conversationId, this.currentUserId)
      .find((candidate) => candidate.id === replyToMessageId)
    if (
      !message ||
      message.deliveryStatus ||
      message.body.type === "revoked" ||
      message.body.type === "unsupported" ||
      message.body.type === "system_event"
    ) {
      throw new AuthFailure("invalid_reply_message", "回复的消息不正确")
    }
    return {
      id: message.id,
      author: message.senderName || (message.isMine ? this.currentUserName : "未知用户"),
      summary: message.content,
      ...(message.senderId && (message.senderType === "user" || message.senderType === "app")
        ? { senderId: message.senderId, senderType: message.senderType }
        : {}),
    }
  }

  private deliverMediaMessage(
    category: "image" | "video",
    conversationId: string,
    clientMessageId: string,
    file: {
      path: string
      name: string
      sizeBytes: number
      contentType: string
      localFileIdentity?: string
    },
    caption: string,
    temporary: boolean,
    replyToMessageId?: string,
  ) {
    if (this.closed || this.sending.has(clientMessageId)) return
    this.sending.add(clientMessageId)
    const fields: Record<string, string> = { client_message_id: clientMessageId }
    if (replyToMessageId) fields.reply_to_message_id = replyToMessageId
    if (caption) {
      fields.caption = caption
      fields.caption_type = "text"
    }
    void this.client
      .postFile(
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${category === "image" ? "images" : "videos"}`,
        fields,
        { ...file, fieldName: category, contentType: file.contentType },
      )
      .then((data) => {
        if (this.closed || !isRecord(data) || !isRecord(data.message)) {
          if (!this.closed)
            throw new AuthFailure(
              "invalid_response",
              `发送${category === "image" ? "图片" : "视频"}响应格式不正确`,
            )
          return
        }
        this.database.upsertMessages([parseMessage(data.message, conversationId)])
        this.onMessagesChanged(conversationId)
        if (temporary) {
          const cleanup = setTimeout(
            () =>
              void removeTemporaryMedia(file.path, file.localFileIdentity).catch(() => undefined),
            60_000,
          )
          cleanup.unref()
        }
      })
      .catch((error: unknown) => this.failMessage(conversationId, clientMessageId, error))
      .finally(() => {
        this.sending.delete(clientMessageId)
      })
  }

  private normalizeCaption(value: string) {
    const caption = value.trim()
    if (caption.length > 5_000) {
      throw new AuthFailure("invalid_caption", "媒体说明不能超过 5000 个字符")
    }
    return caption
  }

  private deliverFileMessage(
    conversationId: string,
    clientMessageId: string,
    file: { path: string; name: string; sizeBytes: number },
    temporary = false,
    replyToMessageId?: string,
  ) {
    if (this.closed || this.sending.has(clientMessageId)) return
    this.sending.add(clientMessageId)
    void this.client
      .postFile(
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/files`,
        {
          client_message_id: clientMessageId,
          ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
        },
        file,
      )
      .then((data) => {
        if (this.closed || !isRecord(data) || !isRecord(data.message)) {
          if (!this.closed) throw new AuthFailure("invalid_response", "发送文件响应格式不正确")
          return
        }
        this.database.upsertMessages([parseMessage(data.message, conversationId)])
        this.onMessagesChanged(conversationId)
        if (temporary) {
          const cleanup = setTimeout(
            () => void rm(file.path, { force: true }).catch(() => undefined),
            60_000,
          )
          cleanup.unref()
        }
      })
      .catch((error: unknown) => this.failMessage(conversationId, clientMessageId, error))
      .finally(() => {
        this.sending.delete(clientMessageId)
      })
  }

  private failMessage(conversationId: string, clientMessageId: string, error: unknown) {
    this.sending.delete(clientMessageId)
    if (this.closed) return
    let message = messageSendErrorMessage(error)
    try {
      if (!this.database.setOutgoingMessageStatus(conversationId, clientMessageId, "failed")) return
    } catch {
      message = "本地消息状态保存失败，请检查存储空间后重试"
    }
    this.onMessagesChanged(conversationId, { conversationId, clientMessageId, message })
  }

  private assertConversationId(conversationId: string) {
    if (!conversationId || conversationId.length > 128) {
      throw new AuthFailure("invalid_conversation", "会话不存在")
    }
  }
}
