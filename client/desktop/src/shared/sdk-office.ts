import type { AuthResult } from "./auth"
import type {
  DesktopClientApp,
  DesktopContactDirectory,
  DesktopProjectSummary,
  LocalSearchMessageResult,
  SaveClientAppInput,
} from "./account-data"
export type OfficeTarget = { targetId: string }
export type ContactRef = { id: string; type: "user" | "app" | "group" }
export type MemberRef = { id: string; type: "user" | "app" }
export type DirectoryPresence = OfficeTarget &
  MemberRef & { viewId: string; online: boolean | null }
export type GroupView = {
  id: string
  name: string
  visibility: string
  announcement: string
  role?: "owner" | "admin" | "member"
  members: (MemberRef & { name: string; role: "owner" | "admin" | "member" })[]
}
export type GroupEdit = { id: string } & (
  | { action: "invite"; members: MemberRef[] }
  | { action: "join" | "leave" | "dissolve" }
  | { action: "rename" | "announcement" | "visibility"; value: string }
  | { action: "add" | "remove" | "promote" | "demote"; member: MemberRef }
)
export type AppEdit =
  | { action: "create" | "update"; id?: string; values: Omit<SaveClientAppInput, "targetId"> }
  | { action: "enable" | "disable" | "delete"; id: string }
export type OfficeReceipt = { id: string; syncPending: boolean }
type CoverRequest = OfficeTarget & { key: string; requestId: string }
type CloudSearchRequest = OfficeTarget & { requestId: string }

export function cloudKeywordProblem(keyword: string) {
  const length = Array.from(keyword.trim()).length
  if (length < 2) return "云端搜索至少需要 2 个字符"
  if (length > 200) return "云端搜索关键词不能超过 200 个字符"
  return ""
}

export interface OfficeBridge {
  searchCloud(
    input: CloudSearchRequest & { keyword: string },
  ): Promise<AuthResult<LocalSearchMessageResult[]>>
  cancelCloudSearch(input: CloudSearchRequest): Promise<AuthResult<null>>
  shareContact(
    input: OfficeTarget & ContactRef & { conversationId: string },
  ): Promise<AuthResult<null>>
  projectCover(input: CoverRequest): Promise<AuthResult<string | null>>
  cancelCover(input: CoverRequest): Promise<AuthResult<null>>
  setPresence(
    input: OfficeTarget & { viewId: string; items: MemberRef[] },
  ): Promise<AuthResult<null>>
  onPresence(callback: (event: DirectoryPresence) => void): () => void
  directory(
    input: OfficeTarget & { refresh: boolean | "if-missing" },
  ): Promise<AuthResult<DesktopContactDirectory>>
  open(input: OfficeTarget & ContactRef): Promise<AuthResult<OfficeReceipt>>
  group(input: OfficeTarget & { id: string }): Promise<AuthResult<GroupView>>
  createGroup(
    input: OfficeTarget & { name: string; members: MemberRef[] },
  ): Promise<AuthResult<OfficeReceipt>>
  editGroup(input: OfficeTarget & GroupEdit): Promise<AuthResult<OfficeReceipt>>
  owned(input: OfficeTarget): Promise<AuthResult<DesktopClientApp[]>>
  editApp(input: OfficeTarget & AppEdit): Promise<AuthResult<OfficeReceipt>>
  secret(
    input: OfficeTarget & { id: string; rotate: boolean },
  ): Promise<AuthResult<{ secret: string; syncPending: boolean }>>
  avatar(
    input: OfficeTarget & { type: "group" | "app"; id: string; bytes: ArrayBuffer },
  ): Promise<AuthResult<OfficeReceipt>>
  linked(input: OfficeTarget & { groupId: string }): Promise<AuthResult<DesktopProjectSummary[]>>
  bind(
    input: OfficeTarget & { groupId: string; projectId: string; bind: boolean },
  ): Promise<AuthResult<OfficeReceipt>>
  onChanged(callback: (event: { targetId: string; groupId?: string }) => void): () => void
}
export type OfficeInput<K extends Exclude<keyof OfficeBridge, "onChanged" | "onPresence">> =
  Parameters<OfficeBridge[K]>[0]
export const OFFICE = {
  searchCloud: "desktop-sdk:search-cloud-messages",
  cancelCloudSearch: "desktop-sdk:cancel-cloud-search",
  shareContact: "desktop-sdk:contact-share",
  projectCover: "desktop-sdk:project-cover",
  cancelCover: "desktop-sdk:project-cover-cancel",
  setPresence: "desktop-sdk:directory-presence-set",
  presence: "desktop-sdk:directory-presence",
  directory: "desktop-sdk:directory",
  open: "desktop-sdk:contact-open",
  group: "desktop-sdk:group-view",
  createGroup: "desktop-sdk:group-create",
  editGroup: "desktop-sdk:group-edit",
  owned: "desktop-sdk:app-owned",
  editApp: "desktop-sdk:app-edit",
  secret: "desktop-sdk:app-secret",
  avatar: "desktop-sdk:office-avatar",
  linked: "desktop-sdk:projects-linked",
  bind: "desktop-sdk:project-bind",
  changed: "desktop-sdk:office-changed",
} as const
