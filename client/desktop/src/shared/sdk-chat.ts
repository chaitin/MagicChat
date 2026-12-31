import type { AuthResult } from "./auth"
import type { DesktopMessageBody } from "./account-data"
import type { ChatTarget, DraftProjection, OutgoingRow } from "./sdk-compose"

// 仅含可直接展示的正文。附件、表情和合并转发仍使用各自的授权与投影。
export type RichBody = Extract<
  DesktopMessageBody,
  { type: "link" | "card" | "chart" | "choice" | "ui" }
>

// 只交付显示字段。文件路径、原始帧、SDK 实例和写命令都不跨窗口。
export type ReadRoom = {
  memberCount?: number
  builtin?: boolean
  entity?: { type: "user" | "app" | "group"; id: string }
  avatarKey?: string
  id: string
  title: string
  kind: "direct" | "group" | "app" | "topic"
  parentId: string | null
  sourceMessageId?: string
  pinned: boolean
  muted: boolean
  unread: number
  mentioned: boolean
  floor: number
  canSend: boolean
  canModerate?: boolean
  canRead: boolean
  lastRead: number
  lastSeq: number
  lastChoiceSeq?: number
  lastMentionedSeq?: number
  lastMessageSender?: import("./account-data").DesktopConversationLastMessageSender
  summary: string
  time: number | null
}
export type ForwardItem = {
  uiAssets?: Record<string, import("./sdk-media").MediaItem>
  author: string
  time: string
  text: string
  kind: "text" | "markdown" | "summary"
  rich?: RichBody
  stickerId?: string
  media?: import("./sdk-media").MediaItem
  bundle?: ForwardItem[]
}
export type ReadMessage = {
  uiChoice?: import("../../../sdk/typescript/ui-message.ts").UIChoiceView
  uiAssets?: Record<string, import("./sdk-media").MediaItem>
  localId?: number
  senderId?: string
  senderAvatarKey?: string
  senderType?: "user" | "app" | "system"
  content?: string
  rich?: RichBody
  bundle?: ForwardItem[]
  stickerId?: string
  media?: import("./sdk-media").MediaItem
  id: string
  seq: number
  author: string
  mine: boolean
  time: string
  text: string
  kind: "text" | "markdown" | "revoked" | "summary"
  replyTo?: string
  replyPreview?: Pick<ReadMessage, "author" | "text" | "mine" | "senderId" | "senderType">
  topic?: import("./account-data").DesktopMessage["topic"]
  details?: import("./sdk-actions").MessageDetails
}
export type ReadPage = {
  /** 仅在话题首屏起点展示，不能参与本会话的消息序号、操作和已读。 */
  source?: ReadMessage
  messages: ReadMessage[]
  before: boolean
  after: boolean
  gap: boolean
  checkingGap?: boolean
  outbox?: OutgoingRow[]
}
export type ReadScope = { targetId: string; viewId: string }
export type ReadMove = ChatTarget & { direction: "before" | "after" | "latest" }
export type ReadQuery = { conversationId: string; requestId: string } & (
  | { mode: "latest"; focusMessageId?: string }
  | { mode: "before" | "after"; seq: number }
  | { mode: "locate"; messageId: string }
)
export type ReadSearch = { keyword: string; cursor?: string | null }
export type ReadHit = {
  conversationId: string
  id: string
  seq: number
  snippet: string
  author: string
  time: string
}
export type ReadResults = { hits: ReadHit[]; nextCursor: string | null }
export type ReadUpdate = ReadScope &
  (
    | {
        type: "live"
        conversationId: string
        requestId: string
        status: import("./sdk-tools").LiveStatus
      }
    | { type: "rooms"; rooms: ReadRoom[] }
    | { type: "draftPreviews"; items: [string, string][] }
    | { type: "connection"; state: "ready" | "connecting" | "disconnected" | "offline" }
    | { type: "queueError"; conversationId?: string; message: string }
    | { type: "page"; requestId: string; conversationId: string; page: ReadPage; range?: ReadQuery }
    | { type: "outbox"; requestId: string; conversationId: string; rows: OutgoingRow[] }
    | { type: "draft"; requestId: string; conversationId: string; draft: DraftProjection }
    | { type: "membersChanged"; requestId: string; conversationId: string }
    | { type: "invalidated"; conversationId: string; lostAccess?: boolean }
    | { type: "error"; requestId?: string; message: string }
  )
export const READ_CHANNELS = {
  start: "desktop-sdk:v1:read-start",
  stop: "desktop-sdk:v1:read-stop",
  select: "desktop-sdk:v1:read-select",
  move: "desktop-sdk:v1:read-move",
  deselect: "desktop-sdk:v1:read-deselect",
  search: "desktop-sdk:v1:read-search",
  changed: "desktop-sdk:v1:read-changed",
} as const
export interface ReadBridge {
  start(scope: ReadScope): Promise<AuthResult<null>>
  stop(scope: ReadScope): Promise<AuthResult<null>>
  select(input: ReadScope & ReadQuery): Promise<AuthResult<null>>
  move(input: ReadMove): Promise<AuthResult<null>>
  deselect(input: ChatTarget): Promise<AuthResult<null>>
  search(input: ReadScope & ReadSearch): Promise<AuthResult<ReadResults>>
  onChanged(fn: (event: ReadUpdate) => void): () => void
}
