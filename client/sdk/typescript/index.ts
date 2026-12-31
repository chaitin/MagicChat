export { createClient, type Client, type Config } from './client.js'
export { createMigrationClient } from './migration.js'
export {
  SDKError,
  errorInfo,
  type SDKErrorInfo,
  type ErrorCategory,
  type ErrorExecution,
  type ErrorRecovery,
  type Options,
  type Priority,
  type ProfileOptions,
  type Event,
  type JsonObject,
} from './common/types.js'
export type { Host, Channel } from './common/channel.js'
export type { ClientState, ClientStateAPI, ConnectionState } from './common/state.js'
export type { SendStatusChanged } from './common/events.js'
export { readMessageBody, type MessageBody } from './messages.js'
export { readConfirmedBody, type ConfirmedBody } from './portable/message-body.js'
export type { BusinessRequest } from './business.js'
export type {
  AccountStorageUsage,
  StorageUsage,
  CachedAttachmentKind,
  CacheClearResult,
} from './storage.js'
export type * from './stickers.js'
export type { AvatarKind, LocalAvatar, AvatarOptions, HeldAvatar } from './avatars.js'
export type { ResourceHandle } from './resources/handle.js'
export type { Conversation, ConversationQuery, UnreadSummary } from './conversations.js'
export type {
  ForwardInput,
  ForwardResult,
  MessageResults,
  SearchQuery,
  FileQuery,
  Message,
  PendingMessage,
  FailedMessage,
  ConfirmedMessage,
  Page,
  MessageQuery,
  LocateQuery,
  UIMessageWindow,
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
  HeldPreview,
  PendingAttachmentRef,
  AttachmentRef,
  TransferProgress,
  UploadInput,
} from './attachments.js'
export type { Target } from '../hosts/common/protocol.js'
export type {
  DraftVersion,
  DraftSnapshot,
  DraftState,
  DraftSubmission,
  DraftEditor,
} from './draft-session.js'
export {
  createPreferences,
  type Preferences,
  type PreferenceBackend,
  type PreferenceValue,
} from './portable/preferences.js'
export type {
  SpeechAPI,
  SpeechHandlers,
  SpeechStream,
  SpeechSocket,
  SpeechTransport,
} from './portable/speech.js'

export * from './ui-message.js'
