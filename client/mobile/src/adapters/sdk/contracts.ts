export type {
  IntegrationClient,
  ModuleSnapshot,
} from "../../../../sdk/typescript/integrations";
import type {
  Client,
  ContactEntry,
  ForwardInput,
  MemberEntry,
} from "@magicchat/client-sdk";
import type { Server, SignIn } from "@magicchat/client-sdk/mobile";
import type {
  MobileManager,
  MobileSession,
} from "../../../modules/magicchat-sdk/contracts";

export type {
  ClientState as SDKState,
  DraftState,
  DraftSubmission,
  SpeechAPI,
  SpeechStream,
  Sticker,
  StickerList,
  StickerVariant,
  HeldSticker,
  ConfirmedMessage,
  ConfirmedBody,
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
} from "@magicchat/client-sdk";

// 业务代码不能自行启动、注销或关闭账号引擎。
export type SDKClient = Pick<
  Client,
  | "account"
  | "modules"
  | "meetings"
  | "documents"
  | "identity"
  | "push"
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
  | "speech"
  | "setOnline"
  | "state"
  | "storage"
  | "subscribe"
  | "sync"
  | "topics"
  | "typing"
> & {
  // 移动端只使用已有的表情，不提供上传或移除收藏的管理操作。
  stickers: Pick<
    Client["stickers"],
    "watch" | "refresh" | "acquireImage" | "add" | "clearCache"
  >;
};
export type SDKSession = Omit<MobileSession, "client"> & { client: SDKClient };
// 仅收窄类型。保留同一 client 对象，不能克隆后丢失离线核验和会话草稿的身份。
export type AccountScope<Capabilities> = {
  account: SDKSession["account"];
  client: Capabilities;
};
export type SDKManager = MobileManager;
export type CodeSender = Pick<
  ReturnType<MobileManager["createAuth"]>,
  "getInfo" | "requestEmailCode"
>;
export type AccountDirectory = Pick<MobileManager, "list"> & {
  createAuth(server: Server): CodeSender;
};
type Credentials<T> = T extends Server ? Omit<T, keyof Server> : never;
export type LoginCredentials = Credentials<SignIn>;
export type MemberRole = MemberEntry["role"];
export type DirectoryEntry = ContactEntry & { role?: MemberRole };
export type ForwardRequest = Required<ForwardInput>;
