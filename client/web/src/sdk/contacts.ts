import type { App, AppEntry, Client, Group, GroupEntry } from "@sdk"
import type {
  ContactApp,
  ContactGroup,
  ResolvedClientUser,
} from "@/lib/client-api/types"
import { listClientContacts } from "@/lib/client-api/account"

export function sdkApp(row: App | AppEntry): ContactApp {
  return {
    id: row.id,
    type: "app",
    name: row.name,
    avatar: row.avatar ?? "",
    description: row.description ?? "",
    creatorUserId: row.creator_user_id ?? null,
    online: false,
    entityRevision: "version" in row ? row.version : undefined,
  }
}

export function sdkGroup(row: Group | GroupEntry): ContactGroup {
  return {
    id: row.id,
    type: "group",
    name: row.name,
    avatar: row.avatar ?? "",
    joined: row.joined,
    visibility: row.visibility === "public" ? "public" : "private",
    memberCount: row.memberCount ?? 0,
    avatarMembers: [],
    entityRevision: "version" in row ? row.version : undefined,
  }
}

export async function sdkDirectory(client: Client) {
  const summary = await client.contacts.refresh()
  // 旧服务端不返回模式，只借用旧接口的模式，不合并两份不同时间的名单。
  const directoryMode =
    summary.directoryMode ?? (await listClientContacts()).directoryMode
  const [users, groups, apps] = await Promise.all([
    client.contacts.listUsers(),
    client.contacts.listGroups(),
    client.contacts.listApps(),
  ])
  return {
    directoryMode,
    userIds: users.map((row) => row.id),
    groups: groups.map(sdkGroup),
    apps: apps.map(sdkApp),
  }
}

export async function sdkUsers(
  client: Client,
  ids: string[]
): Promise<ResolvedClientUser[]> {
  const rows = await client.contacts.getUsers(ids)
  return rows.flatMap((row) =>
    row
      ? [
          {
            type: "user" as const,
            id: row.id,
            name: row.name,
            nickname: row.nickname ?? "",
            avatar: row.avatar ?? "",
            email: row.email ?? "",
            phone: row.phone ?? "",
            online: false,
            lastOnlineAt: null,
            entityRevision: row.version,
            updatedAt: "",
          },
        ]
      : []
  )
}
