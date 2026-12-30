export { createClient, type Client, type Config } from './client.js'
export {
  SDKError,
  errorInfo,
  type SDKErrorInfo,
  type ErrorCategory,
  type Options,
  type Priority,
  type ProfileOptions,
  type Event,
  type JsonObject,
} from './common/types.js'
export type { Host, Channel } from './common/channel.js'
export type { SendStatusChanged } from './common/events.js'
export { readMessageBody, type MessageBody } from './messages.js'
export type { BusinessRequest } from './business.js'
export type { AvatarKind, LocalAvatar, AvatarOptions } from './avatars.js'
export type { Conversation, ConversationQuery, UnreadSummary } from './conversations.js'
export type {
  ForwardInput,
  ForwardResult,
  MessageResults,
  SearchQuery,
  FileQuery,
  Message,
  Page,
  MessageQuery,
  LocateQuery,
} from './messages.js'
export type { Presence, presenceAPI } from './presence.js'
export type * from './apps.js'
export type * from './history.js'
export type { TypingStatus, IncomingNotification } from './realtime.js'
export type { AuthUser } from '../hosts/auth/types.js'
export type { MemberRef, GroupResult } from './groups.js'
export type * from './contacts.js'
export type {
  AttachmentKind,
  AttachmentMessage,
  AttachmentOptions,
  AttachmentState,
  AttachmentStatus,
  LocalAttachment,
  HeldAttachment,
  TransferProgress,
  UploadInput,
} from './attachments.js'
export type { Target } from '../hosts/common/protocol.js'

export {
  createIntegrations,
  type IntegrationClient,
  type DocumentWorkspace,
  type DocumentTarget,
  type MeetingLaunch,
  type ModuleSnapshot,
} from './integrations.js'
export type * from './meeting-media.js'
export {
  normalizeMeetingReference,
  normalizeMeetingCard,
  type MeetingReference,
  type MeetingCard,
} from './meeting-reference.js'
export {
  normalizeDocumentCardMetadata,
  type DocumentCardMetadata,
  type DocumentFormat,
  type DocumentSource,
} from './document-card.js'
