import type { ClientContacts, ContactApp, ContactUser } from "@/core/models"
import type { EntityProfile, EntityReference } from "@/domain/entities/entity-profile"
import type { DirectorySection } from "@/features/contacts/contact-directory-model"
import type {
  SDKSession,
  DirectoryApp,
  DirectoryEntry,
  DirectoryGroup,
  DirectoryUser,
  DirectoryUserProfile,
  MemberRole,
} from "@/adapters/sdk/contracts"

type Client = SDKSession["client"]
export type GroupField = "name" | "announcement"
export type SDKProfile = EntityProfile & { announcement?: string; myRole?: MemberRole }

function contactUser(row: DirectoryUser): ContactUser {
  return {
    id: row.id,
    type: "user",
    name: row.name || "未命名用户",
    nickname: row.nickname ?? "",
    avatar: row.avatar ?? "",
    email: "",
    phone: "",
    online: false,
    lastOnlineAt: null,
  }
}
function contactApp(row: DirectoryApp): ContactApp {
  return {
    id: row.id,
    type: "app",
    name: row.name || "未命名应用",
    avatar: row.avatar ?? "",
    creatorUserId: row.creator_user_id ?? null,
    description: row.description ?? "",
    online: false,
  }
}

// 目录只保留轻量行，完整联系方式和群内资料不混入共享列表。
export function directoryContacts(rows: DirectoryEntry[]): ClientContacts {
  const contacts: ClientContacts = { users: [], groups: [], apps: [] }
  for (const row of rows) {
    if (row.pending) continue
    if (row.type === "user") contacts.users.push(contactUser(row))
    else if (row.type === "app") contacts.apps.push(contactApp(row))
    else
      contacts.groups.push({
        type: "group",
        id: row.id,
        name: row.name || "未命名群组",
        avatar: row.avatar ?? "",
        avatarMembers: [],
        joined: row.joined,
        visibility: row.visibility === "public" ? "public" : "private",
        memberCount: row.memberCount ?? 0,
      })
  }
  return contacts
}

// 只有当前账号目录再次确认过的用户可以参与邮箱/手机号查找，群成员轻量行不经过这里。
export async function hydrateDirectory(
  book: Pick<Client["contacts"], "getUsers">,
  contacts: ClientContacts,
  signal: AbortSignal,
): Promise<ClientContacts> {
  const details = new Map<string, DirectoryUserProfile>()
  for (let offset = 0; offset < contacts.users.length && !signal.aborted; offset += 100) {
    const ids = contacts.users.slice(offset, offset + 100).map((u) => u.id)
    const rows = await book.getUsers(ids, { signal }).catch(() => [])
    if (signal.aborted) return contacts
    for (const row of rows) if (row?.inDirectory === true && ids.includes(row.id)) details.set(row.id, row)
  }
  if (!details.size || signal.aborted) return contacts
  return {
    ...contacts,
    users: contacts.users.map((user) => {
      const profile = details.get(user.id)
      return profile
        ? { ...user, email: profile.email?.trim() ?? "", phone: profile.phone?.trim() ?? "" }
        : user
    }),
  }
}

export function memberSections(rows: DirectoryEntry[], keyword: string): DirectorySection[] {
  const query = keyword.trim().toLocaleLowerCase()
  const roles: Record<MemberRole, string> = { owner: "群主", admin: "管理员", member: "成员" }
  const ordered: Record<MemberRole, DirectorySection["data"]> = { owner: [], admin: [], member: [] }
  for (const row of rows) {
    if (row.type === "group" || !row.role || !Object.hasOwn(roles, row.role)) continue
    const role = roles[row.role]
    const nickname = row.type === "user" ? row.nickname : undefined
    if (query && ![row.name, nickname, role].some((value) => value?.toLocaleLowerCase().includes(query)))
      continue
    const key = row.type + ":" + row.id
    const subtitle = row.type === "app" ? role + " · 应用" : role
    const entry = row.pending ? { ...row, name: "资料待更新" } : row
    ordered[row.role].push(
      entry.type === "user"
        ? { key, type: "user", value: contactUser(entry), subtitle }
        : { key, type: "app", value: contactApp(entry), subtitle },
    )
  }
  const data = [...ordered.owner, ...ordered.admin, ...ordered.member]
  return [{ data, count: data.length }]
}

function groupDetails(row: DirectoryGroup): SDKProfile {
  return {
    type: "group",
    id: row.id,
    displayName: row.name,
    avatar: row.avatar ?? "",
    avatarMembers: [],
    joined: row.joined,
    visibility: row.visibility === "public" ? "public" : "private",
    memberCount: row.memberCount ?? 0,
    announcement: row.joined ? (row.announcement ?? "") : undefined,
    myRole: row.joined ? row.myRole : undefined,
  }
}

export function watchProfile(
  book: Pick<Client["contacts"], "watchUser" | "watchApp" | "watchGroup" | "getUsers">,
  ref: EntityReference,
  receive: (profile: SDKProfile | null) => void,
  fail: (error: unknown) => void,
) {
  let live = true
  let version = 0
  const accept = (value: SDKProfile | null) => {
    if (live) receive(value?.id === ref.id ? value : null)
  }
  const error = (reason: unknown) => {
    version++
    if (live) fail(reason)
  }
  let stop: () => void
  if (ref.type === "group") stop = book.watchGroup(ref.id, (row) => accept(row && groupDetails(row)), error)
  else if (ref.type === "app")
    stop = book.watchApp(
      ref.id,
      (row) => {
        const current = ++version
        if (!row || row.id !== ref.id) return accept(null)
        const profile: SDKProfile = {
          type: "app",
          id: row.id,
          avatar: row.avatar ?? "",
          displayName: row.name,
          description: row.description ?? "",
          developerName: null,
          online: null,
        }
        accept(profile)
        const creator = row.creator_user_id
        if (creator)
          void book
            .getUsers([creator])
            .then(([user]) => {
              if (live && current === version && user?.id === creator && user.inDirectory)
                accept({ ...profile, developerName: user.nickname?.trim() || user.name })
            })
            .catch(() => {})
      },
      error,
    )
  else
    stop = book.watchUser(
      ref.id,
      (row) =>
        accept(
          row && {
            type: "user",
            id: row.id,
            displayName: row.nickname?.trim() || row.name,
            avatar: row.avatar ?? "",
            name: row.name,
            nickname: row.nickname ?? "",
            email: row.email ?? "",
            phone: row.phone ?? "",
          },
        ),
      error,
    )
  return () => {
    live = false
    stop()
  }
}

export function canEditGroup(profile: SDKProfile) {
  return (
    profile.type === "group" && profile.joined && (profile.myRole === "owner" || profile.myRole === "admin")
  )
}

export async function updateGroup(
  groups: Pick<Client["groups"], "rename" | "setAnnouncement">,
  profile: SDKProfile,
  field: GroupField,
  value: string,
) {
  if (!canEditGroup(profile)) throw Error("forbidden")
  const text = value.trim()
  if ((!text && field === "name") || Array.from(text).length > (field === "name" ? 50 : 200))
    throw Error("invalid_value")
  const result =
    field === "name" ? await groups.rename(profile.id, text) : await groups.setAnnouncement(profile.id, text)
  return result.syncPending
}
