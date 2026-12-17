import {
  ClientDataRequestError,
  createRequestError,
  normalizeVisibility,
  readJson,
} from "./core"
import type {
  ClientDataFetch,
  ClientDataSuccessEnvelope,
  ClientDataErrorEnvelope,
  ClientUserResponse,
  CurrentClientUserResponse,
  UploadCurrentClientAvatarResponse,
  UpdateCurrentClientUserInput,
  ContactUserResponse,
  ListClientContactsResponse,
  ResolveClientUsersResponse,
  ContactAppResponse,
  ContactGroupResponse,
  ClientUser,
  ContactUser,
  ContactApp,
  ContactGroup,
  ContactGroupAvatarMember,
  ResolvedClientUser,
} from "./types"

export async function getCurrentClientUser(fetcher: ClientDataFetch = fetch) {
  const response = await fetcher("/api/client/me", {
    credentials: "include",
    method: "GET",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<CurrentClientUserResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载当前用户失败")
  }

  const user = (
    payload as ClientDataSuccessEnvelope<CurrentClientUserResponse> | undefined
  )?.data?.user

  return normalizeClientUser(user)
}

export async function updateCurrentClientUser(
  input: UpdateCurrentClientUserInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher("/api/client/me", {
    body: JSON.stringify(input),
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    method: "PATCH",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<CurrentClientUserResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "更新个人信息失败")
  }

  const user = (
    payload as ClientDataSuccessEnvelope<CurrentClientUserResponse> | undefined
  )?.data?.user

  return normalizeClientUser(user)
}

export async function uploadCurrentClientAvatar(
  file: File,
  fetcher: ClientDataFetch = fetch
) {
  const formData = new FormData()
  formData.set("file", file)

  const response = await fetcher("/api/client/me/avatar", {
    body: formData,
    credentials: "include",
    method: "POST",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<UploadCurrentClientAvatarResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "上传头像失败")
  }

  const user = (
    payload as
      ClientDataSuccessEnvelope<UploadCurrentClientAvatarResponse> | undefined
  )?.data?.user

  return normalizeClientUser(user)
}

export async function resolveClientUsers(
  userIds: string[],
  fetcher: ClientDataFetch = fetch
): Promise<ResolvedClientUser[]> {
  const response = await fetcher("/api/client/users/resolve", {
    body: JSON.stringify({ user_ids: userIds }),
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ResolveClientUsersResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载用户资料失败")
  }
  const users = (
    payload as ClientDataSuccessEnvelope<ResolveClientUsersResponse> | undefined
  )?.data?.users
  if (!Array.isArray(users)) {
    throw new ClientDataRequestError("用户资料响应格式不正确")
  }
  return users.map((user) => {
    const profile = normalizeContactUser(user)
    if (!user.updated_at) {
      throw new ClientDataRequestError("用户资料响应格式不正确")
    }
    return { ...profile, updatedAt: user.updated_at }
  })
}

export async function listClientContacts(fetcher: ClientDataFetch = fetch) {
  const response = await fetcher("/api/client/contacts", {
    credentials: "include",
    method: "GET",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListClientContactsResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载通讯录失败")
  }

  const data = (
    payload as ClientDataSuccessEnvelope<ListClientContactsResponse> | undefined
  )?.data

  if (
    !data ||
    !Array.isArray(data.apps) ||
    !Array.isArray(data.groups) ||
    !Array.isArray(data.user_ids) ||
    data.user_ids.some((id) => typeof id !== "string")
  ) {
    throw new ClientDataRequestError("通讯录响应格式不正确")
  }


  return {
    apps: data.apps.map(normalizeContactApp),
    groups: data.groups.map(normalizeContactGroup),
    userIds: data.user_ids,
  }
}

function normalizeClientUser(user: ClientUserResponse | undefined): ClientUser {
  if (!user?.created_at || !user.email || !user.id || !user.name) {
    throw new ClientDataRequestError("当前用户响应格式不正确")
  }

  return {
    avatar: user.avatar ?? "",
    createdAt: user.created_at,
    email: user.email,
    id: user.id,
    lastOnlineAt: user.last_online_at ?? null,
    name: user.name,
    nickname: user.nickname ?? "",
    phone: user.phone ?? "",
    status: user.status === "disabled" ? "disabled" : "active",
  }
}

export function normalizeContactUser(
  contact: ContactUserResponse | undefined
): ContactUser {
  if (!contact?.email || !contact.id || !contact.name) {
    throw new ClientDataRequestError("通讯录响应格式不正确")
  }

  return {
    avatar: contact.avatar ?? "",
    email: contact.email,
    id: contact.id,
    lastOnlineAt: contact.last_online_at ?? null,
    name: contact.name,
    nickname: contact.nickname ?? "",
    online: Boolean(contact.online),
    phone: contact.phone ?? "",
    type: "user",
  }
}

export function normalizeContactApp(app: ContactAppResponse | undefined): ContactApp {
  if (
    !app?.id ||
    !app.name ||
    (app.creator_user_id !== null && typeof app.creator_user_id !== "string")
  ) {
    throw new ClientDataRequestError("通讯录响应格式不正确")
  }

  return {
    avatar: app.avatar ?? "",
    creatorUserId: app.creator_user_id,
    description: app.description ?? "",
    id: app.id,
    name: app.name,
    online: Boolean(app.online),
    type: "app",
  }
}

export function normalizeContactGroup(
  group: ContactGroupResponse | undefined
): ContactGroup {
  if (!group?.id || !group.name) {
    throw new ClientDataRequestError("通讯录响应格式不正确")
  }

  return {
    avatar: group.avatar ?? "",
    avatarMembers: (group.avatar_members ?? []).map(
      normalizeContactGroupAvatarMember
    ),
    id: group.id,
    joined: Boolean(group.joined),
    memberCount: group.member_count ?? 0,
    name: group.name,
    type: "group",
    visibility: normalizeVisibility(group.visibility),
  }
}

function normalizeContactGroupAvatarMember(
  member:
    NonNullable<ContactGroupResponse["avatar_members"]>[number] | undefined
): ContactGroupAvatarMember {
  if (
    !member?.id ||
    (member.type !== "user" && member.type !== "app") ||
    (member.type === "app" && !member.name)
  ) {
    throw new ClientDataRequestError("通讯录群头像成员响应格式不正确")
  }
  return {
    avatar: member.avatar ?? "",
    id: member.id,
    name: member.name ?? "",
    nickname: member.nickname ?? "",
    role:
      member.role === "owner" || member.role === "admin"
        ? member.role
        : ("member" as const),
    type: member.type,
  }
}
