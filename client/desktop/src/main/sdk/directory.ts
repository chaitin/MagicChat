import type { ActiveAccount, desktopResources } from "@magicchat/client-sdk/desktop"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { setImmediate } from "node:timers/promises"
import type { Asset } from "./media-index.ts"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AuthFailure, type AuthUser } from "../../shared/auth.ts"
import {
  createUserSearchIndex,
  matchesUserSearch,
  type UserSearchIndex,
} from "../../shared/user-search.ts"
import type {
  DesktopContactDirectory,
  LocalSearchCategory,
  DesktopClientApp,
  DesktopConversation,
  UpdateProfileInput,
  AvatarRequest,
  AvatarResult,
} from "../../shared/account-data.ts"
import type {
  ContactRef,
  DirectoryPresence,
  GroupView,
  MemberRef,
  OfficeInput,
} from "../../shared/sdk-office.ts"
import { isValidAvatarUpload } from "../message-files/selection-policy.ts"

export type OfficeSession = {
  client: ActiveAccount["client"]
  serverUrl: string
  userId: string
  signal: AbortSignal
  check: () => void
}
export function invalid() {
  return new AuthFailure("invalid_input", "输入或目标不正确，请重新选择")
}
export function forbidden() {
  return new AuthFailure("forbidden", "已无权执行该操作，请刷新后重试")
}
export function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
    throw invalid()
  return value
}
export async function withUpload<T>(bytes: ArrayBuffer, send: (path: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "jiying-office-"))
  try {
    const file = join(root, "upload")
    await writeFile(file, new Uint8Array(bytes), { mode: 0o600, flag: "wx" })
    return await send(file)
  } finally {
    await rm(root, { force: true, recursive: true }).catch(() =>
      console.warn("临时上传副本清理失败"),
    )
  }
}
export async function readImage(
  io: typeof desktopResources,
  handle: Parameters<typeof desktopResources.openStream>[0],
  signal: AbortSignal,
  limit: number,
  type?: string,
) {
  try {
    if (handle.sizeBytes > limit || !handle.sizeBytes) throw invalid()
    const { stream } = await io.openStream(handle, { signal })
    const chunks: Buffer[] = []
    for await (const bytes of stream) chunks.push(bytes)
    const data = Buffer.concat(chunks)
    const mime = type ?? handle.contentType
    if (
      !mime ||
      ![
        "image/png",
        "image/webp",
        "image/jpeg",
        "image/gif",
        "image/avif",
        "image/svg+xml",
      ].includes(mime)
    )
      throw invalid()
    return "data:" + mime + ";base64," + data.toString("base64")
  } finally {
    await handle.release().catch(() => {})
  }
}
function profile(user: AuthUser): AuthUser {
  return {
    id: user.id,
    name: user.name,
    nickname: user.nickname ?? "",
    email: user.email,
    phone: user.phone ?? "",
    avatar: user.avatar?.startsWith("/assets/avatars/builtin/") ? user.avatar : "",
  }
}
function appView(app: DesktopClientApp): DesktopClientApp {
  const {
    id,
    name,
    description,
    visibility,
    userIds,
    enabled,
    connectionStatus,
    createdAt,
    updatedAt,
  } = app
  return {
    id,
    name,
    description,
    visibility,
    userIds,
    enabled,
    connectionStatus,
    createdAt,
    updatedAt,
    avatar: "",
  }
}
export function createDirectory(session: OfficeSession, io: typeof desktopResources) {
  const { client, userId, signal, check } = session
  let visible = new Set<string>(),
    ownedIds = new Set<string>()
  let epoch = 0
  // 仅复用当前账号的名称索引。结果始终取自本次授权名单，不缓存目录条目。
  const nameIndexes = new Map<string, { name: string; nickname: string; index: UserSearchIndex }>()
  const key = (item: ContactRef) => item.type + ":" + uuid(item.id)
  const assertVisible = (item: ContactRef) => {
    check()
    if (!visible.has(key(item))) throw forbidden()
  }
  // 仅跟踪主窗当前视图可见的联系人，切页时保留交集。初值、重置和事件排序由 SDK watch 处理。
  let presenceView = ""
  const watching = new Map<string, () => void>()
  function stopPresence(keep?: ReadonlySet<string>) {
    for (const [id, stop] of watching) {
      if (keep?.has(id)) continue
      watching.delete(id)
      stop()
    }
    if (!keep) presenceView = ""
  }
  signal.addEventListener("abort", () => stopPresence(), { once: true })
  function setPresence(
    { targetId, viewId, items }: OfficeInput<"setPresence">,
    send: (value: DirectoryPresence) => void,
  ) {
    check()
    uuid(viewId)
    if (!Array.isArray(items) || items.length > 64) throw invalid()
    if (!items.length) {
      if (viewId === presenceView) stopPresence()
      return null
    }
    const next = new Set<string>()
    for (const item of items) {
      if (item?.type !== "user" && item?.type !== "app") throw invalid()
      assertVisible(item)
      next.add(key(item))
    }
    stopPresence(viewId === presenceView ? next : undefined)
    presenceView = viewId
    for (const { type, id } of items) {
      const k = key({ type, id })
      if (watching.has(k)) continue
      const stop = client.presence.watch(type, id, ({ online }) => {
        if (
          !signal.aborted &&
          presenceView === viewId &&
          watching.get(k) === stop &&
          visible.has(k)
        )
          send({ targetId, viewId, type, id, online })
      })
      watching.set(k, stop)
    }
    return null
  }
  function avatarType(id: string, type: AvatarRequest["type"]) {
    if (type !== "user" && type !== "group" && type !== "app") throw invalid()
    if (!(type === "user" && id === userId) && !(type === "app" && ownedIds.has(id)))
      assertVisible({ id, type })
    return type
  }
  // 资料卡不依赖聊天分页。预览期间沿用通讯录头像的可见范围，失权时立即释放。
  const previews = new Set<Asset>()
  function prunePreviews() {
    for (const asset of previews) {
      if (asset.source.type !== "avatar") continue
      try {
        avatarType(asset.source.id, asset.source.kind)
      } catch {
        asset.controller.abort()
      }
    }
  }
  signal.addEventListener(
    "abort",
    () => {
      nameIndexes.clear()
      for (const asset of previews) asset.controller.abort()
    },
    { once: true },
  )
  function previewAvatar(id: string, type: AvatarRequest["type"]): Asset {
    check()
    const kind = avatarType(uuid(id), type)
    const asset: Asset = {
      controller: new AbortController(),
      identity: kind + ":" + id,
      item: { key: randomUUID(), kind: "image", name: "头像" },
      mime: "",
      source: { type: "avatar", kind, id },
    }
    previews.add(asset)
    asset.controller.signal.addEventListener("abort", () => previews.delete(asset), { once: true })
    return asset
  }
  const receipt = (value: { id: string; syncPending: boolean }) => ({
    id: value.id,
    syncPending: value.syncPending,
  })
  async function directory(refresh: boolean) {
    if (refresh) {
      await client.contacts.refresh({ signal })
      check()
    }
    return readDirectory(true)
  }
  async function readDirectory(mayRetry: boolean): Promise<DesktopContactDirectory> {
    const stamp = epoch
    const [people, groups, apps] = await Promise.all([
      client.contacts.listUsers({ sort: "name" }, { signal }),
      client.contacts.listGroups({ sort: "name" }, { signal }),
      client.contacts.listApps({ sort: "name" }, { signal }),
    ])
    check()
    if (stamp !== epoch) {
      // 首次补齐未加入的公开群时，SDK 也会通知成员权限失效。丢弃整批旧结果，
      // 只重读一次最新名单，不重复同步目录，也不放宽已撤销的权限。
      if (mayRetry) return readDirectory(false)
      throw new AuthFailure("stale_response", "通讯录已更新，请刷新后重试")
    }
    visible = new Set([...people, ...groups, ...apps].map(key))
    for (const k of nameIndexes.keys()) if (!visible.has(k)) nameIndexes.delete(k)
    prunePreviews()
    stopPresence(visible)
    const result: DesktopContactDirectory = {
      users: people.map((u) => ({
        id: u.id,
        name: u.name,
        nickname: u.nickname ?? "",
        email: "",
        phone: "",
        online: null,
        avatarId: u.id,
        avatarType: "user",
      })),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        avatarType: "group",
        avatarId: g.id,
        memberCount: g.memberCount ?? 0,
        joined: g.joined,
        visibility: g.visibility,
      })),
      apps: apps.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description ?? "",
        avatarId: a.id,
        avatarType: "app",
        creatorUserId: a.creator_user_id,
        online: null,
      })),
    }
    return result
  }
  // 资料卡与搜索共享当前账号的在途读取，不缓存第二份名单。空目录也是有效快照。
  let pendingRead: Promise<DesktopContactDirectory> | undefined
  function ensureDirectory() {
    return (pendingRead ??= directory(false)
      .catch((error) => {
        check()
        if (error?.code !== "directory_not_ready" || !client.state.current().online) throw error
        return directory(true)
      })
      .finally(() => {
        pendingRead = undefined
      }))
  }
  async function searchNames(category: Exclude<LocalSearchCategory, "messages">, keyword: string) {
    const book = await ensureDirectory()
    check()
    const stamp = epoch
    function checkSearch() {
      check()
      if (stamp !== epoch) throw new AuthFailure("stale_response", "通讯录已更新，请重新搜索")
    }
    const term = keyword.normalize("NFKC").toLowerCase()
    const usePinyin = /[a-z]/.test(term)
    const includeUsers = category === "all" || category === "contacts"
    const userHits = new Set<string>()
    if (includeUsers && book.users.length) {
      // SDK 在本地资料中匹配邮箱和电话，列表摘要不含这些字段。只用命中 ID 筛选当前名单。
      const digits = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, "") : ""
      const hits = await client.contacts.listUsers(
        { keyword: digits || term, sort: "id" },
        { signal },
      )
      checkSearch()
      for (const hit of hits) userHits.add(hit.id)
    }
    let built = 0
    async function filter<T extends DesktopContactDirectory[keyof DesktopContactDirectory][number]>(
      rows: T[],
    ) {
      const literal: T[] = [],
        details: T[] = [],
        phonetic: T[] = []
      for (const row of rows) {
        const { name } = row
        const nickname = row.avatarType === "user" ? row.nickname : ""
        const text = nickname ? name + " " + nickname : name
        if (text.normalize("NFKC").toLowerCase().includes(term)) {
          literal.push(row)
          continue
        }
        if (
          (row.avatarType === "user" && userHits.has(row.id)) ||
          (row.avatarType === "app" &&
            row.description.normalize("NFKC").toLowerCase().includes(term))
        ) {
          details.push(row)
          continue
        }
        if (!usePinyin || !/\p{Script=Han}/u.test(text)) continue
        const k = row.avatarType + ":" + row.id
        let cached = nameIndexes.get(k)
        if (!cached || cached.name !== name || cached.nickname !== nickname) {
          const index = createUserSearchIndex({ name, nickname, email: "", phone: "" })
          cached = { name, nickname, index }
          nameIndexes.set(k, cached)
          // 大通讯录首次转拼音时分批让出主进程，恢复前重新核对账号与目录版本。
          if (++built % 128 === 0) {
            await setImmediate()
            checkSearch()
          }
        }
        if (matchesUserSearch(cached.index, term)) phonetic.push(row)
      }
      // 名称和昵称优先，其次是联系方式或应用描述，最后是拼音。
      return literal.concat(details, phonetic)
    }
    return {
      users: includeUsers ? await filter(book.users) : [],
      groups: category === "all" || category === "groups" ? await filter(book.groups) : [],
      apps: category === "all" || category === "apps" ? await filter(book.apps) : [],
    }
  }
  async function owned() {
    const rows = await client.apps.listOwned({ signal })
    check()
    ownedIds = new Set(rows.map((row) => row.id))
    prunePreviews()
    return rows.map(appView)
  }
  async function owner(id: string) {
    if (!ownedIds.has(uuid(id))) throw forbidden()
    const app = await client.apps.get(id, { signal })
    check()
    if (app.id !== id || !ownedIds.has(id)) throw forbidden()
  }
  async function group(id: string, refresh = false): Promise<GroupView> {
    const ref = { id, type: "group" as const }
    assertVisible(ref)
    const stamp = epoch
    const data = await client.contacts.getGroup(id, { full: true, refresh, signal })
    if (!data || data.id !== id) throw forbidden()
    const members = data.joined ? await client.contacts.listGroupMembers(id, {}, { signal }) : []
    assertVisible(ref)
    if (stamp !== epoch) throw forbidden()
    const me = members.find((row) => row.type === "user" && row.id === userId)
    return {
      id,
      name: data.name,
      announcement: data.announcement ?? "",
      visibility: data.visibility,
      role: data.joined ? (me?.role ?? data.myRole) : undefined,
      members: members.map((m) => ({
        id: m.id,
        type: m.type,
        role: m.role,
        name: (m.type === "user" && m.nickname) || m.name,
      })),
    }
  }
  async function open(ref: ContactRef) {
    assertVisible(ref)
    if (ref.type === "group") {
      const info = await group(ref.id)
      if (!info.role) throw forbidden()
      return { id: ref.id, syncPending: false }
    }
    if (ref.type !== "user" && ref.type !== "app") throw invalid()
    return receipt(
      await client.conversations.create(
        ref.type === "app" ? { type: "app", appId: ref.id } : { type: "direct", userId: ref.id },
      ),
    )
  }
  function member(raw: MemberRef) {
    if (!raw || !["app", "user"].includes(raw.type) || raw.id === userId) throw invalid()
    return { type: raw.type, id: uuid(raw.id) }
  }
  async function editGroup(input: OfficeInput<"editGroup">) {
    const { id, action } = input
    const info = await group(id, true)
    if (action === "join" && !info.role && info.visibility === "public")
      return client.groups.join(id)
    if (!info.role) throw forbidden()
    if (action === "leave" && info.role !== "owner") return client.groups.leave(id)
    if (info.role === "member") throw forbidden()
    if (input.action === "invite") {
      if (!Array.isArray(input.members) || !input.members.length || input.members.length > 500)
        throw invalid()
      const additions = input.members.map(member)
      const seen = new Set(info.members.map(key))
      for (const ref of additions) {
        assertVisible(ref)
        if (seen.has(key(ref))) throw invalid()
        seen.add(key(ref))
      }
      return client.groups.addMembers(id, additions)
    }
    if (action === "dissolve" && info.role === "owner") return client.groups.dissolve(id)
    if ("value" in input && typeof input.value === "string") {
      if (action === "rename") return client.groups.rename(id, input.value.trim())
      if (action === "announcement") return client.groups.setAnnouncement(id, input.value)
      if (action === "visibility" && (input.value === "public" || input.value === "private"))
        return client.groups.setVisibility(id, input.value)
    }
    if ("member" in input) {
      const ref = member(input.member),
        existing = info.members.find((m) => key(m) === key(ref))
      if (action === "add" && !existing) {
        assertVisible(ref)
        return client.groups.addMembers(id, [ref])
      }
      if (!existing || existing.role === "owner") throw forbidden()
      if (action === "remove" && (info.role === "owner" || existing.role === "member"))
        return client.groups.removeMember(id, ref)
      if (info.role === "owner" && (action === "promote" || action === "demote"))
        return client.groups.setMemberRole(id, ref, action === "promote" ? "admin" : "member")
    }
    throw forbidden()
  }
  async function editApp(input: OfficeInput<"editApp">) {
    const { id, action } = input
    if (action !== "create") await owner(uuid(id))
    if (action === "delete") {
      const value = await client.apps.delete(id!)
      ownedIds.delete(id!)
      prunePreviews()
      return receipt(value)
    }
    if (action === "enable" || action === "disable") {
      const value = await client.apps.setEnabled(id!, action === "enable")
      return { id: id!, syncPending: value.syncPending }
    }
    if (!("values" in input) || !(action === "create" || action === "update")) throw invalid()
    const { name, description, visibility, userIds } = input.values
    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof description !== "string" ||
      !["public", "creator", "restricted"].includes(visibility) ||
      !Array.isArray(userIds)
    )
      throw invalid()
    const values = {
      name: name.trim(),
      description,
      visibility,
      userIds:
        visibility === "restricted"
          ? userIds.map((id) => {
              assertVisible({ id, type: "user" })
              return id
            })
          : [],
    }
    const result =
      action === "create" ? await client.apps.create(values) : await client.apps.update(id!, values)
    // 创建和普通修改只返回身份与同步结果。连接密钥必须通过创建者的显式查看命令获得。
    return { id: result.app.id, syncPending: result.syncPending }
  }
  async function avatar(input: OfficeInput<"avatar">) {
    if (!isValidAvatarUpload(input.bytes)) throw invalid()
    const { id, type } = input
    if (type === "app") await owner(id)
    else if (type !== "group" || !["owner", "admin"].includes((await group(id, true)).role ?? ""))
      throw forbidden()
    return withUpload(input.bytes, async (source) => {
      check()
      const upload = { source, name: "avatar.webp", contentType: "image/webp" }
      const result =
        type === "app"
          ? await client.apps.uploadAvatar(id, upload)
          : await client.groups.setAvatar(id, upload)
      return { id, syncPending: result.syncPending }
    })
  }
  return {
    directory,
    ensureDirectory,
    searchNames,
    async shareContact({ type, id, conversationId }: OfficeInput<"shareContact">) {
      if (type !== "user" && type !== "group" && type !== "app") throw invalid()
      const ref = { type, id: uuid(id) }
      assertVisible(ref)
      const dest = await client.conversations.get(uuid(conversationId), { signal })
      assertVisible(ref)
      if (
        dest?.id !== conversationId ||
        dest.canSend !== true ||
        dest.archived ||
        dest.hidden ||
        (dest.type === "topic" && !dest.participating)
      )
        throw forbidden()
      await client.messages.send({
        conversationId,
        body: { type: "entity_card", entity_type: type, entity_id: id },
      })
      return null
    },
    setPresence,
    stopPresence,
    open,
    group,
    owned,
    editGroup,
    editApp,
    avatar,
    previewAvatar,
    assertVisible,
    invalidate(id?: string) {
      epoch++
      nameIndexes.clear()
      if (id) visible.delete("group:" + id)
      else {
        stopPresence()
        visible.clear()
        ownedIds.clear()
      }
      prunePreviews()
    },
    async createGroup(input: OfficeInput<"createGroup">) {
      if (
        typeof input.name !== "string" ||
        !input.name.trim() ||
        !Array.isArray(input.members) ||
        input.members.length > 500
      )
        throw invalid()
      const members = input.members.map(member)
      members.forEach(assertVisible)
      return receipt(
        await client.conversations.create({
          type: "group",
          name: input.name.trim(),
          memberIds: members.filter((m) => m.type === "user").map((m) => m.id),
          appIds: members.filter((m) => m.type === "app").map((m) => m.id),
        }),
      )
    },
    async secret({ id, rotate }: OfficeInput<"secret">) {
      if (typeof rotate !== "boolean") throw invalid()
      check()
      if (!ownedIds.has(uuid(id))) throw forbidden()
      const value = rotate
        ? await client.apps.regenerateSecret(id)
        : await client.apps.getCredentials(id, { signal })
      check()
      if (value.app.id !== id || !ownedIds.has(id)) throw forbidden()
      return {
        secret: value.connectionSecret,
        syncPending: "syncPending" in value && value.syncPending === true,
      }
    },
    async me() {
      return profile(await client.account.getMe({ signal }))
    },
    async updateProfile({ nickname, avatar }: UpdateProfileInput) {
      if (typeof nickname === "string" && avatar === undefined)
        return profile(await client.account.updateProfile({ nickname: nickname.trim() }))
      if (
        typeof avatar === "string" &&
        /^[/]assets[/]avatars[/]builtin[/][0-9]{2}[.]webp$/.test(avatar) &&
        nickname === undefined
      )
        return profile(await client.account.updateProfile({ avatar }))
      throw invalid()
    },
    async uploadProfile(bytes: ArrayBuffer) {
      if (!isValidAvatarUpload(bytes)) throw invalid()
      return withUpload(bytes, async (source) => {
        check()
        return profile(
          await client.account.uploadAvatar({
            source,
            name: "avatar.webp",
            contentType: "image/webp",
          }),
        )
      })
    },
    async image({ id, type, cacheOnly, refresh }: AvatarRequest): Promise<AvatarResult> {
      if (type === "project" || type === "topic")
        return { status: "fallback", type: type === "project" ? type : "group" }
      avatarType(id, type)
      const handle = await client.avatars.acquire(type, id, {
        signal,
        cacheOnly: cacheOnly === true,
        refresh: refresh === true,
      })
      if (!handle) return { status: "fallback", type }
      const resourceUrl = await readImage(io, handle, signal, 5 * 1024 * 1024)
      avatarType(id, type)
      return { status: "ready", type, resourceUrl }
    },
    async invalidateAvatar({ type, id }: Omit<AvatarRequest, "theme">) {
      await client.avatars.remove(avatarType(id, type), id)
      return null
    },
    async conversations(): Promise<DesktopConversation[]> {
      const list = await client.conversations.list({}, { signal })
      return list
        .filter((c) => !c.hidden && !c.archived && c.canSend === true && c.type !== "topic")
        .map((c) => ({
          id: c.id,
          type: c.type,
          name: c.name || c.entityProfile?.nickname || c.entityProfile?.name || "会话",
          memberCount: c.memberCount ?? 0,
          avatarId: c.entityProfile?.id ?? c.id,
          avatarType:
            c.entityProfile?.type ??
            (c.type === "direct" ? "user" : c.type === "app" ? "app" : "group"),
          createdAt: "",
          lastMessageAt: null,
          lastMessageSummary: "",
          pinned: !!c.pinned,
          notificationMuted: !!c.muted,
          isBuiltinAssistant: !!c.isBuiltinAssistant,
          canSend: true,
          unreadCount: c.unreadCount,
        }))
    },
  }
}
