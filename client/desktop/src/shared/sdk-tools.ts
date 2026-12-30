import type { AuthResult } from "./auth"
import type { ReadScope } from "./sdk-chat"
import type { ChatTarget } from "./sdk-compose"
import type {
  DesktopConversation,
  DesktopLocalAttachment,
  DesktopMessageReactionUser,
} from "./account-data"

export type LocalHistoryQuery = ChatTarget & { keyword?: string; cursor?: string }
export type LocalHistoryPage<T> = { items: T[]; nextCursor: string | null }
export type LocalTopicRow = Pick<
  DesktopConversation,
  "id" | "name" | "createdAt" | "lastMessageSummary" | "avatarType" | "avatarId"
> & {
  topic?: { sourceMessageId?: string; sourceSender?: { id: string; type: "user" | "app" } }
}
export type LocalFileRow = Pick<DesktopLocalAttachment, "id" | "createdAt"> & {
  body: Pick<DesktopLocalAttachment["body"], "name" | "sizeBytes">
}
export type RoomCommand = ReadScope & { conversationId: string } & (
    | { action: "pin" | "mute"; enabled: boolean }
    | { action: "dismiss" | "restore" }
  )
export type HistoryKind = "files" | "topics"
export type HistoryPage = {
  items: { id: string; title: string; extra?: string; archived?: boolean }[]
  nextCursor: string | null
}
export type StickerItem = { id: string; name: string; personal: boolean; builtin: boolean }
export type LiveStatus = { online?: boolean | null; typing?: string }
export type Usage = { history: number; attachments: number; avatars: number; stickers: number }
export interface ChatTools {
  manage(input: RoomCommand): Promise<AuthResult<null>>
  hidden(input: ReadScope): Promise<AuthResult<{ id: string; title: string }[]>>
  localTopics(input: LocalHistoryQuery): Promise<AuthResult<LocalHistoryPage<LocalTopicRow>>>
  localAttachments(input: LocalHistoryQuery): Promise<AuthResult<LocalHistoryPage<LocalFileRow>>>
  history(
    input: ChatTarget & { kind: HistoryKind; cursor?: string },
  ): Promise<AuthResult<HistoryPage>>
  selectTopic(input: ChatTarget & { id: string }): Promise<AuthResult<string>>
  typing(input: ChatTarget & { active: boolean }): Promise<AuthResult<null>>
  reactionUsers(
    input: ChatTarget & { messageId: string; text: string },
  ): Promise<AuthResult<DesktopMessageReactionUser[]>>
  stickerList(input: ChatTarget & { refresh: boolean }): Promise<AuthResult<StickerItem[]>>
  stickerImage(input: ChatTarget & { id: string; thumbnail: boolean }): Promise<AuthResult<string>>
  stickerEdit(
    input: ChatTarget &
      (
        | { action: "upload"; bytes: ArrayBuffer; name: string }
        | { action: "add" | "remove"; id: string }
      ),
  ): Promise<AuthResult<{ syncPending: boolean }>>
  sendSticker(input: ChatTarget & { id: string; snapshotId: string }): Promise<AuthResult<null>>
  usage(input: ReadScope): Promise<AuthResult<Usage>>
  retryConnection(input: ReadScope): Promise<AuthResult<null>>
}
export type ToolInput<K extends keyof ChatTools> = Parameters<ChatTools[K]>[0]
export const CHAT_TOOLS = {
  manage: "desktop-sdk:v1:tools-manage",
  hidden: "desktop-sdk:v1:tools-hidden",
  history: "desktop-sdk:v1:tools-history",
  localTopics: "desktop-sdk:v1:tools-local-topics",
  localAttachments: "desktop-sdk:v1:tools-local-attachments",
  selectTopic: "desktop-sdk:v1:tools-selectTopic",
  typing: "desktop-sdk:v1:tools-typing",
  reactionUsers: "desktop-sdk:v1:tools-reactionUsers",
  stickerList: "desktop-sdk:v1:tools-stickerList",
  stickerImage: "desktop-sdk:v1:tools-stickerImage",
  stickerEdit: "desktop-sdk:v1:tools-stickerEdit",
  sendSticker: "desktop-sdk:v1:tools-sendSticker",
  usage: "desktop-sdk:v1:tools-usage",
  retryConnection: "desktop-sdk:v1:tools-retryConnection",
} as const
