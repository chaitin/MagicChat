import type { AuthResult } from "./auth"
import type { ReadScope, RichBody } from "./sdk-chat"
import type { MessageBridge } from "./sdk-actions"

export type MentionChoice = { targetType: "user" | "app" | "all"; id: string; label: string }
export type MentionMember = MentionChoice & { avatarKey?: string }
export type ChatDraft = {
  text: string
  markdown: boolean
  mentions: (MentionChoice & { start: number; end: number })[]
  replyTarget: { id: string } | null
}
export type DraftProjection = {
  snapshotId: string
  editSeq: number
  content: ChatDraft
  loading: boolean
  submitting: boolean
  preserveText?: boolean
  saving: boolean
  warning?: string
  review?: { id: string; text: string; kind: "text" | "media" | "transcript" }
}
export type OutgoingRow = {
  rich?: RichBody
  markdown?: string
  stickerId?: string
  media?: import("./sdk-media").MediaItem
  localId: number
  clientMessageId: string
  text: string
  status: "pending" | "retrying" | "failed"
  reason?: string
  time: number
}
export type ChatTarget = ReadScope & { conversationId: string; requestId: string }
export const WRITE_CHANNELS = {
  draining: "desktop-sdk:v1:prepare-close",
  drained: "desktop-sdk:v1:edits-complete",
  edit: "desktop-sdk:v1:draft-edit",
  quote: "desktop-sdk:v1:draft-quote",
  submit: "desktop-sdk:v1:draft-submit",
  resolve: "desktop-sdk:v1:draft-resolve",
  flush: "desktop-sdk:v1:draft-flush",
  retry: "desktop-sdk:v1:retry",
  deleteFailed: "desktop-sdk:v1:delete-failed",
  read: "desktop-sdk:v1:read-visible",
  members: "desktop-sdk:v1:mention-members",
  revoke: "desktop-sdk:v1:message-revoke",
  reedit: "desktop-sdk:v1:message-reedit",
  react: "desktop-sdk:v1:message-react",
  vote: "desktop-sdk:v1:message-vote",
  forward: "desktop-sdk:v1:message-forward",
  topic: "desktop-sdk:v1:message-topic",
  cards: "desktop-sdk:v1:message-cards",
  rich: "desktop-sdk:v1:message-rich",
} as const
export interface WriteBridge extends MessageBridge {
  edit(input: ChatTarget & { editSeq: number; content: ChatDraft }): Promise<AuthResult<string>>
  quote(input: ChatTarget & { messageId: string; snapshotId: string }): Promise<AuthResult<null>>
  submit(input: ChatTarget & { editSeq: number; snapshotId: string }): Promise<AuthResult<null>>
  resolve(input: ChatTarget & { reviewId: string; restore: boolean }): Promise<AuthResult<null>>
  flush(input: ChatTarget): Promise<AuthResult<null>>
  retry(input: ChatTarget & { localId: number; clientMessageId: string }): Promise<AuthResult<null>>
  deleteFailed(
    input: ChatTarget & { localId: number; clientMessageId: string },
  ): Promise<AuthResult<null>>
  read(input: ChatTarget & { seq: number }): Promise<AuthResult<null>>
  members(input: ChatTarget): Promise<AuthResult<MentionMember[]>>
}
export type WriteInput<K extends keyof WriteBridge> = Parameters<WriteBridge[K]>[0]
