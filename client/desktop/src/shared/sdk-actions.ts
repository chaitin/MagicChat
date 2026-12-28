import type { AuthResult } from "./auth"
import type { ChatTarget } from "./sdk-compose"
import type { DesktopMessageReactionUser, SendRichMessageBody } from "./account-data"

export type SharedCard = { entityType: "user" | "app" | "group"; entityId: string; name: string }
export type VoteView = {
  selection: "single" | "multiple"
  options: { id: string; label: string; count: number }[]
  mine: string[]
  total: number
}
export type MessageDetails = {
  canReact: boolean
  canForward: boolean
  canStartTopic: boolean
  canRevoke: boolean
  reactions: { text: string; count: number; mine: boolean; first?: DesktopMessageReactionUser }[]
  choice?: VoteView
  chart?: Extract<SendRichMessageBody, { type: "chart" }>
}
export type ForwardPlan = {
  messageIds: string[]
  targetConversationIds: string[]
  mode: "separate" | "merged"
}
export type ForwardReceipt = { failed: string[]; retryId?: string; syncPending: boolean }
export type TopicStep =
  | { action: "create"; messageId: string }
  | { action: "participate" | "archive" }
export type TopicReceipt = { id: string; syncPending: boolean }
export interface MessageBridge {
  revoke(input: ChatTarget & { messageId: string }): Promise<AuthResult<{ editable: boolean }>>
  reedit(input: ChatTarget & { messageId: string; snapshotId: string }): Promise<AuthResult<null>>
  react(
    input: ChatTarget & { messageId: string; text: string; reacted: boolean },
  ): Promise<AuthResult<null>>
  vote(input: ChatTarget & { messageId: string; optionIds: string[] }): Promise<AuthResult<null>>
  forward(
    input: ChatTarget & ({ plan: ForwardPlan } | { retryId: string }),
  ): Promise<AuthResult<ForwardReceipt>>
  topic(input: ChatTarget & TopicStep): Promise<AuthResult<TopicReceipt>>
  cards(input: ChatTarget): Promise<AuthResult<SharedCard[]>>
  rich(
    input: ChatTarget & { snapshotId: string; body: SendRichMessageBody },
  ): Promise<AuthResult<null>>
}
