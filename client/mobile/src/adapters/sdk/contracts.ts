import type { Client, ContactEntry, ForwardInput, MemberEntry } from "../../../../sdk/typescript/index"
import type { Server, SignIn } from "../../../../sdk/hosts/mobile"
import type { MobileManager, MobileSession } from "../../../modules/magicchat-sdk/contracts"

export type {
  AppEntry as DirectoryApp,
  AttachmentMessage as AttachmentInput,
  AuthUser as SelfProfile,
  CachedAttachmentKind,
  CloudAttachment as CloudFile,
  Conversation as ConversationSnapshot,
  Event as SDKEvent,
  ForwardResult as ForwardReceipt,
  Group as DirectoryGroup,
  HeldAttachment as HeldFile,
  MemberRef,
  Page as SDKMessagePage,
  TopicSnapshot as TopicRow,
  User as DirectoryUserProfile,
  UserEntry as DirectoryUser,
} from "../../../../sdk/typescript/index"

// 业务代码不能自行启动、注销或关闭账号引擎。
export type SDKClient = Pick<
  Client,
  | "account"
  | "attachments"
  | "avatars"
  | "contacts"
  | "conversations"
  | "device"
  | "drafts"
  | "groups"
  | "messages"
  | "presence"
  | "reconnect"
  | "request"
  | "setOnline"
  | "storage"
  | "subscribe"
  | "sync"
  | "topics"
  | "typing"
>
export type SDKSession = Omit<MobileSession, "client"> & { client: SDKClient }
// 仅收窄类型。保留同一 client 对象，不能克隆后丢失离线核验和会话草稿的身份。
export type AccountScope<Capabilities> = {
  account: SDKSession["account"]
  client: Capabilities
}
export type SDKManager = MobileManager
export type CodeSender = Pick<ReturnType<MobileManager["createAuth"]>, "getInfo" | "requestEmailCode">
export type AccountDirectory = Pick<MobileManager, "list"> & { createAuth(server: Server): CodeSender }
type Credentials<T> = T extends Server ? Omit<T, keyof Server> : never
export type LoginCredentials = Credentials<SignIn>
export type MemberRole = MemberEntry["role"]
export type DirectoryEntry = ContactEntry & { role?: MemberRole }
export type ForwardRequest = Required<ForwardInput>
