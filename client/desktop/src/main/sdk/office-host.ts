import type { BrowserWindow } from "electron"
import {
  ACCOUNT_DATA_CHANNELS as data,
  type UpdateProfileInput,
  type UploadProfileAvatarInput,
  type AvatarRequest,
  type LocalSearchInput,
  type LocalSearchResponse,
} from "../../shared/account-data.ts"
import { OFFICE, type OfficeInput } from "../../shared/sdk-office.ts"
import { createDirectory, invalid, type OfficeSession } from "./directory.ts"
import type { sdkAccounts } from "./auth"
import { AuthFailure } from "../../shared/auth.ts"
import { accountFailure } from "./owner.ts"

// 只有目录读取故障可以降级；认证、授权、取消和过期请求仍由 IPC 统一拒绝。
function directoryProblem(error: unknown) {
  const code = (error as { code?: string } | null)?.code
  switch (code) {
    case "directory_not_ready":
      return accountFailure(error)
    case "offline":
      return new AuthFailure(code, "当前离线，无法同步通讯录")
    case "network":
    case "timeout":
      return new AuthFailure(code, "通讯录同步失败，请检查网络后重试")
    case "storage":
      return new AuthFailure(code, "本机通讯录读写失败，请检查存储空间")
    case "busy":
    case "rate_limited":
    case "bad_response":
    case "internal_error":
      return new AuthFailure(code, "暂时无法加载通讯录，请稍后重试")
    default:
      throw error
  }
}

export type Accounts = Awaited<ReturnType<typeof sdkAccounts>>
export type OfficeContext = {
  session: OfficeSession
  directory: ReturnType<typeof createDirectory>
}
export type Register = <T>(channel: string, operation: (raw: unknown) => Promise<T>) => void
export function installDirectory(
  controller: Accounts,
  main: () => BrowserWindow | null,
  handle: Register,
) {
  let current: OfficeContext | undefined
  let revision = 0
  function send(channel: string, value: unknown) {
    const win = main()
    if (win && !win.isDestroyed()) win.webContents.send(channel, value)
  }
  function get(targetId: string) {
    const session = controller.workspace(targetId)
    if (current?.session.signal === session.signal) return current
    const directory = createDirectory(session, controller.resources)
    current = { session, directory }
    const stop = session.client.subscribe((event) => {
      if (session.signal.aborted) return
      if (event.name === "profiles.changed" && event.data.removed.length) {
        directory.invalidate()
        send(OFFICE.changed, { targetId })
        return
      }
      if (event.name === "contacts.changed" && !event.data.initial) directory.invalidate()
      if (
        event.name === "members.revoked" ||
        event.name === "group.changed" ||
        event.name === "contacts.changed"
      ) {
        const groupId = event.name === "contacts.changed" ? undefined : event.data.groupId
        if (event.name === "members.revoked" || (event.name === "group.changed" && event.data.left))
          directory.invalidate(groupId)
        send(OFFICE.changed, { targetId, groupId })
      }
    })
    session.signal.addEventListener(
      "abort",
      () => {
        stop()
        if (current?.session.signal === session.signal) current = undefined
      },
      { once: true },
    )
    return current
  }
  function changed(targetId: string, type: "user" | "app" | "group", id: string) {
    send(data.changed, {
      targetId,
      revision: ++revision,
      domains: ["contacts"],
      conversationIds: [],
      avatarChange: { type, id },
    })
  }
  function route<T>(channel: string, action: (ctx: OfficeContext, raw: unknown) => Promise<T>) {
    handle(channel, async (raw) => {
      const id = typeof raw === "string" ? raw : (raw as { targetId: string })?.targetId
      const ctx = get(id)
      const result = await action(ctx, raw)
      ctx.session.check()
      return result
    })
  }
  route(OFFICE.directory, ({ directory }, raw) => {
    const { refresh } = raw as OfficeInput<"directory">
    return refresh === "if-missing"
      ? directory.ensureDirectory()
      : directory.directory(refresh === true)
  })
  route(OFFICE.setPresence, async ({ directory }, raw) =>
    directory.setPresence(raw as OfficeInput<"setPresence">, (value) =>
      send(OFFICE.presence, value),
    ),
  )
  // 独立于 searchLocal，综合搜索和本地分类都不能触发云端消息查询。
  route(OFFICE.searchCloud, (_ctx, raw) => {
    const { targetId, requestId, keyword } = raw as OfficeInput<"searchCloud">
    return controller.reader(targetId).searchCloud(requestId, keyword)
  })
  route(OFFICE.cancelCloudSearch, async (_ctx, raw) => {
    const { targetId, requestId } = raw as OfficeInput<"cancelCloudSearch">
    return controller.reader(targetId).cancelCloudSearch(requestId)
  })
  route(data.searchLocal, async ({ directory, session }, raw): Promise<LocalSearchResponse> => {
    const { targetId, query, category } = raw as LocalSearchInput
    if (
      typeof query !== "string" ||
      !query.trim() ||
      query.length > 120 ||
      !["all", "messages", "apps", "groups", "contacts"].includes(category)
    )
      throw invalid()
    const keyword = query.trim().toLocaleLowerCase()
    let directoryError: string | undefined
    const list =
      category === "messages"
        ? null
        : await directory.searchNames(category, keyword).catch((error) => {
            session.check()
            const problem = directoryProblem(error)
            if (category !== "all") throw problem
            directoryError = problem.message
            return null
          })
    session.check()
    const messages =
      category === "all" || category === "messages"
        ? await controller.reader(targetId).local(keyword)
        : { items: [], hasMore: false }
    function section<T>(items: T[]) {
      return { items: items.slice(0, 40), hasMore: items.length > 40 }
    }
    return {
      ...(directoryError && { directoryError }),
      messages,
      contacts: section((list?.users ?? []).map((u) => ({ ...u, kind: "contact" as const }))),
      groups: section((list?.groups ?? []).map((g) => ({ ...g, kind: "group" as const }))),
      apps: section((list?.apps ?? []).map((a) => ({ ...a, kind: "app" as const }))),
    }
  })
  route(OFFICE.open, ({ directory }, raw) => directory.open(raw as OfficeInput<"open">))
  route(OFFICE.shareContact, ({ directory }, raw) =>
    directory.shareContact(raw as OfficeInput<"shareContact">),
  )
  route(OFFICE.group, ({ directory }, raw) => directory.group((raw as OfficeInput<"group">).id))
  route(OFFICE.owned, ({ directory }) => directory.owned())
  route(OFFICE.secret, ({ directory }, raw) => directory.secret(raw as OfficeInput<"secret">))
  route(OFFICE.createGroup, ({ directory }, raw) =>
    directory.createGroup(raw as OfficeInput<"createGroup">),
  )
  route(OFFICE.editGroup, ({ directory }, raw) =>
    directory.editGroup(raw as OfficeInput<"editGroup">),
  )
  route(OFFICE.editApp, ({ directory }, raw) => directory.editApp(raw as OfficeInput<"editApp">))
  route(OFFICE.avatar, async ({ directory, session }, raw) => {
    const input = raw as OfficeInput<"avatar">
    const saved = await directory.avatar(input)
    session.check()
    changed(input.targetId, input.type, input.id)
    return saved
  })
  route(data.getAvatar, ({ directory }, raw) => directory.image(raw as AvatarRequest))
  route(data.invalidateAvatar, ({ directory }, raw) =>
    directory.invalidateAvatar(raw as Omit<AvatarRequest, "theme">),
  )
  route(data.getProfile, ({ directory }) => directory.me())
  route(data.updateProfile, async ({ session, directory }, raw) => {
    const input = raw as UpdateProfileInput
    const result = await directory.updateProfile(input)
    session.check()
    changed(input.targetId, "user", session.userId)
    return result
  })
  route(data.uploadProfileAvatar, async ({ session, directory }, raw) => {
    const input = raw as UploadProfileAvatarInput
    const result = await directory.uploadProfile(input.bytes)
    session.check()
    changed(input.targetId, "user", session.userId)
    return result
  })
  return { get, releaseView: () => current?.directory.stopPresence() }
}
