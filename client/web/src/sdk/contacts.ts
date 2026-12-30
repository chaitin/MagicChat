import type { App, AppEntry, Client, Group, GroupEntry } from "@sdk"
import type {
  ContactApp,
  ContactGroup,
  ResolvedClientUser,
} from "@/lib/client-api/types"

export function sdkApp(row: App | AppEntry): ContactApp {
  return {
    id: row.id,
    type: "app",
    name: row.name,
    avatar: row.avatar ?? "",
    description: row.description ?? "",
    creatorUserId: row.creator_user_id ?? null,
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
  let stale = false
  try {
    await client.contacts.refresh()
  } catch (error) {
    // 身份或权限错误不能回退到旧名单。
    if (
      !(error instanceof Error) ||
      !["offline", "network", "timeout"].includes(error.message)
    )
      throw error
    stale = true
  }
  const [users, groups, apps] = await Promise.all([
    client.contacts.listUsers(),
    client.contacts.listGroups(),
    client.contacts.listApps(),
  ])
  return {
    stale: stale || [...users, ...groups, ...apps].some((row) => row.pending),
    userIds: users.filter((row) => !row.pending).map((row) => row.id),
    groups: groups.filter((row) => !row.pending).map(sdkGroup),
    apps: apps.filter((row) => !row.pending).map(sdkApp),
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
