import { randomUUID } from "node:crypto"
import { createChatReader } from "./chat-reader.ts"
import { isUnconfirmedWrite } from "./ipc-writes.ts"
import type {
  ActiveAccount,
  Account,
  createAccountManager,
  createAuth,
  NativeAuthorize,
} from "@magicchat/client-sdk/desktop"
import {
  AuthFailure,
  normalizeEmail,
  type AccountSummary,
  type AppInfo,
  type Connection,
  type ServerProfile,
  type SignInInput,
  type ThirdPartySignInInput,
} from "../../shared/auth.ts"

type Manager = Pick<
  ReturnType<typeof createAccountManager>,
  "current" | "list" | "login" | "loginWithThirdParty" | "restore" | "switchTo" | "close" | "logout"
>
type Recovery = { read(): Promise<unknown>; save(key: string | null): Promise<void> }
type Options = {
  beforeLeave?: (targetId: string) => void | Promise<void>
  onBound?: (session: import("./reminders.ts").DesktopSession) => void
  focusedWriter?: () => boolean
  manager: Manager
  auth: typeof createAuth
  recovery: Recovery
  servers: () => ServerProfile[]
  ended: (targetId: string, problem: AuthFailure) => void
}
type Binding = {
  scope: AbortController
  session: ActiveAccount
  connection: Connection
  stop: () => void
  reader?: ReturnType<typeof createChatReader>
}
const messages: Record<string, string> = {
  network: "无法连接服务器，请检查网络",
  offline: "当前处于离线状态",
  directory_not_ready: "本机通讯录尚未同步，请联网后重试",
  stale_response: "数据已更新，请重新查询",
  timeout: "请求超时，请稍后重试",
  invalid_server: "请使用 HTTPS 服务器或本机回环地址",
  invalid_email: "请输入有效的邮箱地址",
  invalid_secret: "请输入正确的密码或 8 位验证码",
  unauthorized: "认证未通过，请检查登录信息或重新登录",
  invalid_session: "登录凭据无效，请重新登录",
  expired_session: "登录已过期，请重新登录",
  account_mismatch: "账号与服务器不匹配",
  account_not_found: "找不到该账号的本机登录，请重新登录",
  account_changed: "登录状态已变化，请重新选择账号",
  account_busy: "账号正在使用，请勿重复登录",
  pending_local_work: "该账号有未处理的待发或已读记录，不能用于只读验证。请切换测试账号。",
  draft_changed: "草稿已变化，请核对后发送",
  forbidden: "当前账号无权执行此操作",
  not_found: "请求的内容已不存在或无法访问",
  invalid_input: "输入内容不符合要求，请修改后提交",
  not_failed: "消息状态已变化，请核对当前队列",
  conversation_unavailable: "已无权访问此会话",
  message_unavailable: "消息不可用，请重新选择",
  attachment_unavailable: "附件已失效或无权访问",
  invalid_filename: "文件名格式不正确，请改名后重试",
  size_mismatch: "附件大小与记录不符，未继续读取",
  invalid_size: "文件大小不符合要求",
  busy: "当前操作尚未完成",
  rate_limited: "请求过于频繁，请稍后重试",
  invalid_provider: "该第三方登录方式不可用",
  invalid_callback: "第三方登录回调不匹配",
  cancelled: "操作已取消",
  storage: "本地数据保存或读取失败，请检查存储空间",
  secure_storage_unavailable: "系统安全存储不可用，请先解锁系统密钥环",
  worker_failure: "账号服务已停止，请重新打开账号",
  bad_response: "服务器返回的数据不正确",
  closed: "账号已关闭，请重新进入",
}
export function accountFailure(error: unknown, write = false): AuthFailure {
  if (error instanceof AuthFailure) return error
  if (write && isUnconfirmedWrite(error))
    return new AuthFailure("unconfirmed", "结果尚未确认，请先刷新核对，不要重复操作")
  const { code, retryAfterSeconds } = (error ?? {}) as { code?: string; retryAfterSeconds?: number }
  const key =
    typeof code === "string" && Object.hasOwn(messages, code)
      ? code
      : typeof code === "string" && code.startsWith("invalid_")
        ? "invalid_input"
        : "internal"
  return new AuthFailure(
    key,
    messages[key] ?? "账号操作未完成，请重试",
    Number.isSafeInteger(retryAfterSeconds) ? retryAfterSeconds : undefined,
  )
}
function loginFailure(error: unknown, method: SignInInput["method"] | "third-party"): never {
  if (error instanceof AuthFailure) throw error
  const { code, loginStage } = (error ?? {}) as { code?: string; loginStage?: string }
  // 桌面宿主启动失败时有些错误只有 message。只匹配固定标记，不展示原始异常。
  const reason = code ?? (error instanceof Error ? error.message : undefined)
  const failure = accountFailure(error)
  const reject = (message: string): never => {
    throw new AuthFailure(failure.code, message, failure.retryAfterSeconds)
  }
  if (loginStage === "missing_session")
    reject("服务器未返回桌面登录凭据，请联系管理员检查服务器版本和网关配置")
  if (loginStage === "identity")
    reject(
      failure.code === "internal"
        ? "无法核实账号身份，请联系管理员检查账号服务"
        : "核实账号身份失败：" + failure.message,
    )
  if (loginStage === "request" && reason === "unauthorized")
    reject(
      method === "email-code"
        ? "邮箱或验证码不正确，验证码也可能已过期，请重新获取"
        : "邮箱或密码不正确，请核对后重试",
    )
  switch (reason) {
    case "account_busy":
      reject("账号数据正在使用中，请完全退出其他即应客户端后重试")
    case "worker_failure":
    case "core_failure":
      reject("本机账号服务启动失败，请完全退出即应后重试。若仍失败，请检查数据目录的读写权限")
    case "storage":
      reject("无法读写本机账号数据，请检查磁盘空间和数据目录权限")
    case "sdk_close_unconfirmed":
      reject("无法确认上次登录已关闭，请完全退出即应后重新打开")
    case "auth_failed":
      reject("服务器未接受登录请求，请联系管理员检查登录服务")
  }
  if (failure.code === "internal")
    reject(
      method === "third-party"
        ? "第三方登录未完成，请重新授权或尝试其他登录方式"
        : "登录未完成，请稍后重试或尝试其他登录方式",
    )
  throw failure
}

function target(server: ServerProfile) {
  return { serverId: server.id, serverUrl: server.url }
}
function stale() {
  return new AuthFailure("stale_target", "账号或服务器已切换，请重新进入")
}

// 只有 Main 持有 SDK 对象。targetId 是这次绑定的随机标识，不是可复用的账号键。
export function createAccountOwner({
  manager,
  auth,
  recovery,
  servers,
  ended,
  focusedWriter,
  onBound,
  beforeLeave,
}: Options) {
  let active: Binding | undefined
  let selection: { connection: Connection; service: ReturnType<typeof createAuth> } | undefined
  const lifetime = new AbortController()
  let busy: Promise<unknown> | undefined
  let closing: Promise<void> | undefined
  function run<T>(work: () => Promise<T>): Promise<T> {
    if (lifetime.signal.aborted) return Promise.reject(stale())
    if (busy) return Promise.reject(new AuthFailure("busy", "正在处理上一项操作，请稍候"))
    const job = Promise.resolve()
      .then(work)
      .finally(() => {
        if (busy === job) busy = undefined
      })
    busy = job
    return job
  }
  function serverFor(account: Account) {
    const server = servers().find((s) => s.id === account.serverId && s.url === account.serverUrl)
    if (!server || account.user.id !== account.userId)
      throw new AuthFailure("account_mismatch", messages.account_mismatch)
    return server
  }
  function requireActive(id: string) {
    if (
      !active ||
      !id ||
      active.connection.targetId !== id ||
      active.session.client !== manager.current()?.client ||
      lifetime.signal.aborted
    )
      throw stale()
    return active
  }
  function detach() {
    active?.scope.abort()
    active?.reader?.close()
    active?.stop()
    active = undefined
    selection = undefined
  }
  function bind(session: ActiveAccount, server: ServerProfile, info: AppInfo) {
    if (
      manager.current()?.client !== session.client ||
      lifetime.signal.aborted ||
      session.client.state.current().lifecycle !== "active"
    )
      throw stale()
    detach()
    const connection: Connection = {
      targetId: randomUUID(),
      server,
      info,
      user: session.account.user,
    }
    const stop = session.client.state.subscribe(({ lifecycle }) => {
      if (active?.session.client !== session.client) return
      const expired = lifecycle === "expired"
      if (!expired && lifecycle !== "failed") return
      detach()
      // 托管 SDK 负责回收引擎。等待换号结束后只清应用的恢复偏好，不再关闭管理器。
      const cleanup = async () => {
        if (active || lifetime.signal.aborted || manager.current()) return
        await recovery.save(null)
      }
      const previous = busy
      const job = Promise.resolve(previous)
        .catch(() => {})
        .then(cleanup)
        .catch(() => {
          console.warn("无法确认失效账号的本地清理状态")
        })
        .finally(() => {
          if (busy === job) busy = undefined
        })
      busy = job
      ended(
        connection.targetId,
        expired
          ? new AuthFailure("unauthorized", "登录已失效，请重新登录")
          : new AuthFailure("worker_failure", messages.worker_failure),
      )
    })
    const binding: Binding = { session, connection, stop, scope: new AbortController() }
    active = binding
    if (focusedWriter)
      onBound?.({
        client: session.client,
        targetId: connection.targetId,
        userId: session.account.userId,
        signal: binding.scope.signal,
        current: () =>
          active === binding &&
          manager.current()?.client === session.client &&
          !lifetime.signal.aborted,
        selected: () => binding.reader?.foreground(),
        resumeMessages: () => binding.reader?.resumeMessages(),
      })
    return connection
  }
  async function activate(
    server: ServerProfile,
    info: AppInfo,
    open: () => Promise<ActiveAccount>,
    expected?: Account,
  ) {
    const previous = active
    if (previous) await beforeLeave?.(previous.connection.targetId)
    // 新选择未落盘时，冷启动宁可不恢复也不能误登上一个账号。
    await recovery.save(null)
    try {
      if (lifetime.signal.aborted) throw stale()
      const session = await open()
      if (
        session.account.serverId !== server.id ||
        session.account.serverUrl !== server.url ||
        session.account.userId !== session.account.user.id ||
        (expected &&
          (expected.key !== session.account.key || expected.userId !== session.account.userId))
      )
        throw new AuthFailure("account_mismatch", messages.account_mismatch)
      await recovery.save(session.account.key)
      return bind(session, server, info)
    } catch (error) {
      if (
        previous &&
        active === previous &&
        manager.current()?.client === previous.session.client
      ) {
        await recovery.save(previous.session.account.key)
      } else {
        if (previous && active === previous) {
          detach()
          ended(previous.connection.targetId, accountFailure(error))
        }
        try {
          await recovery.save(null)
        } finally {
          await manager.close()
        }
      }
      throw error
    }
  }
  async function resume(key: string, automatic: boolean) {
    const saved = (await manager.list()).find((a) => a.key === key)
    if (!saved) throw new AuthFailure("account_not_found", messages.account_not_found)
    const server = serverFor(saved)
    const info = await auth(target(server)).getInfo(lifetime.signal)
    if (automatic) {
      // 只恢复显式记录的键；网络暂不可用时不改变选择，也不自动打开其他账号。
      const session = await manager.restore(key)
      try {
        if (
          session.account.key !== key ||
          session.account.userId !== saved.userId ||
          serverFor(session.account).id !== server.id
        )
          throw stale()
        return bind(session, server, info)
      } catch (error) {
        await manager.close()
        throw error
      }
    }
    return activate(server, info, () => manager.switchTo(key), saved)
  }
  function selected(id: string) {
    if (!id || !selection || selection.connection.targetId !== id || active) throw stale()
    return selection
  }
  return {
    run,
    async restore() {
      if (active) return requireActive(active.connection.targetId).connection
      const key = await recovery.read()
      if (typeof key !== "string" || !key) return null
      try {
        return await resume(key, true)
      } catch (error) {
        const failure = accountFailure(error)
        if (
          [
            "account_not_found",
            "account_mismatch",
            "unauthorized",
            "invalid_session",
            "expired_session",
          ].includes(failure.code)
        )
          await recovery.save(null)
        throw failure
      }
    },
    async connect(server: ServerProfile) {
      if (active) throw stale()
      const service = auth(target(server))
      const info = await service.getInfo(lifetime.signal)
      const connection: Connection = { targetId: randomUUID(), server, info, user: null }
      selection = { service, connection }
      return connection
    },
    async sendCode(id: string, email: string) {
      const { connection, service } = selected(id)
      if (!connection.info.emailCodeLoginEnabled)
        throw new AuthFailure("method_disabled", "服务器未启用验证码登录")
      return service.requestEmailCode(normalizeEmail(email), lifetime.signal)
    },
    async login(input: SignInInput) {
      const {
        connection: { server, info },
      } = selected(input?.targetId)
      const email = normalizeEmail(input.email)
      if (input.method !== "password" && input.method !== "email-code")
        throw new AuthFailure("invalid_method", "登录方式无效")
      if (input.method === "password" ? !info.passwordLoginEnabled : !info.emailCodeLoginEnabled)
        throw new AuthFailure("method_disabled", "服务器未启用该登录方式")
      const credentials =
        input.method === "password" ? { password: input.secret } : { code: input.secret }
      return activate(server, info, () =>
        manager.login({ ...target(server), email, ...credentials }, lifetime.signal),
      ).catch((error) => loginFailure(error, input.method))
    },
    async thirdParty(
      input: ThirdPartySignInInput,
      authorize: (server: ServerProfile, name: string) => NativeAuthorize,
      signal?: AbortSignal,
    ) {
      const {
        connection: { server, info },
      } = selected(input?.targetId)
      const provider = info.thirdPartyProviders.find((p) => p.key === input.providerKey)
      if (!provider) throw new AuthFailure("invalid_provider", messages.invalid_provider)
      return activate(server, info, () =>
        manager.loginWithThirdParty(
          target(server),
          input.providerKey,
          authorize(server, provider.name),
          signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal,
        ),
      ).catch((error) => loginFailure(error, "third-party"))
    },
    async list(): Promise<AccountSummary[]> {
      const items = await manager.list()
      return items.flatMap((account) => {
        const server = servers().find(
          (item) => item.id === account.serverId && item.url === account.serverUrl,
        )
        if (!server) return []
        const { user, key } = account
        return [
          {
            key,
            name: user.nickname || user.name || user.email,
            serverName: server.name,
            current: active?.session.account.key === key,
          },
        ]
      })
    },
    async switchTo(input: { targetId: string | null; key: string }) {
      if (input?.targetId !== null || active) requireActive(input?.targetId ?? "")
      if (typeof input?.key !== "string" || !input.key) throw stale()
      if (active && active.session.account.key === input.key) return active.connection
      return resume(input.key, false)
    },
    async protectServer(id: string) {
      if ((await manager.list()).some((s) => s.serverId === id))
        throw new AuthFailure("server_in_use", "该服务器仍有已保存的登录，请先退出对应账号")
    },
    initialize(targetId: string) {
      requireActive(targetId)
      return null
    },
    info(targetId: string) {
      return requireActive(targetId).connection.info
    },
    workspace(targetId: string) {
      if (!focusedWriter) throw stale()
      const binding = requireActive(targetId)
      return {
        client: binding.session.client,
        accountKey: binding.session.account.key,
        serverId: binding.session.account.serverId,
        userId: binding.session.account.userId,
        serverUrl: binding.session.account.serverUrl,
        signal: binding.scope.signal,
        check() {
          if (binding.scope.signal.aborted || requireActive(targetId) !== binding) throw stale()
        },
      }
    },
    reader(targetId: string) {
      const binding = requireActive(targetId)
      const { client, account } = binding.session
      return (binding.reader ??= createChatReader(
        client,
        account.userId,
        () =>
          active === binding && manager.current()?.client === client && !lifetime.signal.aborted,
        focusedWriter ? { client, focused: focusedWriter } : undefined,
      ))
    },
    recordingTarget: () => active?.reader?.recordingTarget(),
    releaseReader() {
      active?.reader?.close()
    },
    stopTyping() {
      active?.reader?.endTyping()
    },
    async leave(targetId: string, logout: boolean) {
      const previous = requireActive(targetId)
      await beforeLeave?.(targetId)
      // 恢复偏好写入失败不能阻止明确的远端撤销；添加账号时则保留原实例。
      let preferenceFailed = false
      try {
        await recovery.save(null)
      } catch (error) {
        if (!logout) throw error
        preferenceFailed = true
      }
      detach()
      try {
        if (logout) await manager.logout()
        else await manager.close()
        if (preferenceFailed) throw new AuthFailure("storage", "已退出登录，但未能更新本机恢复设置")
      } catch (error) {
        const problem = accountFailure(error)
        ended(previous.connection.targetId, problem)
        throw problem
      }
      return null
    },
    close() {
      if (!closing) {
        lifetime.abort()
        detach()
        closing = Promise.resolve(busy)
          .catch(() => {})
          .then(() => manager.close())
      }
      return closing
    },
  }
}
