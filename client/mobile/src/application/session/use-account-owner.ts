import { preferenceStrings } from "@/adapters/sdk/preferences"
import { Alert } from "react-native"
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react"
import type { AccountDirectory, SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { openSDKManager } from "@/adapters/sdk/runtime"
import { startup, productSDK } from "@/config/sdk-mode"
import type { ServerConfig } from "@/core/server-model"
import { createRecoveryTiming, MOBILE_PERF_ENABLED } from "@/diagnostics/mobile-perf"
import { traceMobileStartup } from "@/diagnostics/mobile-startup"
import { needsVerification, subscribeAccount, terminalFailure } from "./accounts"
import { isStorageFailure, sdkFailureMessage } from "@/adapters/sdk/failure"
import { automaticAccount, disableAutoRestore, resumeWorkspace } from "./account-recovery"
import { createSessionSignals, type SessionSignals } from "./session-signals"
import { useAccountCommands, type AccountControls, type AccountCommand } from "./use-account-commands"
import { accountFeedback, initialFeedback } from "./account-feedback"
import { useSessionLifecycle } from "./use-session-lifecycle"
import { useServers } from "@/providers/server-provider"
import { reauthHint } from "./login-assistance"

const recoveryKey = (key: string) => "@magicchat/sdk/recheck/v1/" + key
const quarantined = new Set<string>()

// 历史隔离未完成的账号不能靠离线恢复重新展示旧数据。重新联网校准后才可放行。
async function checkRecovery(manager: SDKManager, session: SDKSession) {
  const key = session.account.key
  try {
    if (!quarantined.has(key) && !(await preferenceStrings.getItem(recoveryKey(key)))) return
    if (needsVerification(session.client)) throw Error("history_blocked")
    const report = await session.client.sync()
    if (report.failed.length || manager.current()?.client !== session.client) throw Error("history_blocked")
    await preferenceStrings.removeItem(recoveryKey(key))
    quarantined.delete(key)
  } catch {
    if (manager.current()?.client === session.client) await manager.close()
    throw Error("history_blocked")
  }
}

export function useAccountOwner(servers: ServerConfig[], enabled: boolean) {
  const [manager] = useState(() => (enabled ? openSDKManager() : null))
  const [initialServers] = useState(servers)
  const [session, setSession] = useState<SDKSession | null>(null)
  const [signals, setSignals] = useState<SessionSignals | null>(null)
  const [generation, setGeneration] = useState(0)
  const [ready, setReady] = useState(false)
  const [feedback, publish] = useReducer(accountFeedback, initialFeedback)
  const pending = useRef<AbortController | null>(null)
  const bound = useRef<SDKSession | null>(null)
  const detach = useRef<(() => void) | null>(null)
  const { selectServer } = useServers()
  const configured = useRef(servers)
  useLayoutEffect(() => {
    configured.current = servers
  }, [servers])
  // 失效时 SDK 可能已清除本机记录，只使用失效实例的身份，不选另一个最近账号。
  const prepareReauth = useCallback(
    (account: SDKSession["account"]) => {
      const hint = reauthHint(configured.current, account)
      if (!hint) return false
      selectServer(hint.serverId)
      publish({ kind: "reauth", reauth: hint })
      return true
    },
    [selectServer],
  )

  // 只在账号管理器完成交接后发布实例；同一账号重新打开也要重建路由、弹层和订阅。
  const bind = useCallback(
    (sdk: SDKManager) => {
      const next = sdk.current()
      if (bound.current?.client === next?.client) return
      detach.current?.()
      detach.current = null
      bound.current = next
      if (next) publish({ kind: "bound" })
      setSession(next)
      setGeneration((n) => n + 1)
      if (!next) {
        setSignals(null)
        return
      }
      const projection = createSessionSignals(
        next.client.state,
        needsVerification(next.client),
        createRecoveryTiming(),
      )
      setSignals(projection)
      // 终止原因仍由领域事件提供；不能把引擎停止等同于历史隔离失败或身份失效。
      const stopAccount = subscribeAccount(sdk, next, (event) => {
        projection.receive(event)
        if (event.name === "auth.expired" || terminalFailure(event)) {
          const scope = event.name === "sync.failed" ? event.data?.scope : undefined
          const history = event.name === "sync.failed" && scope !== "engine"
          if (history) {
            const key = next.account.key
            quarantined.add(key)
            void preferenceStrings.setItem(recoveryKey(key), "1").catch(() => {})
          }
          detach.current?.()
          detach.current = null
          bound.current = null
          setSignals(null)
          setSession(null)
          setGeneration((n) => n + 1)
          publish({
            kind: "closed",
            status: history
              ? sdkFailureMessage(Error("history_blocked"))
              : scope === "engine"
                ? sdkFailureMessage(Error("worker_failure"))
                : "登录已失效，请重新登录。",
          })
          if (event.name === "auth.expired") prepareReauth(next.account)
          void disableAutoRestore(preferenceStrings).catch(() => {})
        } else if (event.name === "account.changed") {
          const current = sdk.current()
          if (current?.client === next.client) setSession({ ...next, account: current.account })
        }
      })
      detach.current = () => {
        stopAccount()
        projection.close()
      }
    },
    [prepareReauth],
  )

  useEffect(() => {
    const boot = new AbortController()
    const tasks = pending
    async function start() {
      if (!manager) return
      const started = MOBILE_PERF_ENABLED ? performance.now() : undefined
      if (started !== undefined) traceMobileStartup("sdk.restore.start")
      const key = await automaticAccount(preferenceStrings)
      const restored = await resumeWorkspace(manager, initialServers, key, boot.signal, (account) => {
        prepareReauth(account)
        void disableAutoRestore(preferenceStrings).catch(() => {})
      })
      if (boot.signal.aborted) return
      if (restored) {
        await checkRecovery(manager, restored)
        if (boot.signal.aborted) return
        bind(manager)
        if (started !== undefined)
          traceMobileStartup("sdk.restore.ready", { elapsedMs: performance.now() - started })
      } else if (key) {
        // 自定义服务器或原生记录暂时不可读时，不能当作用户主动关闭了自动恢复。
        publish({
          kind: "notice",
          status: "自动恢复未成功。未找到匹配的本机登录或服务器，请检查账号和服务器设置。",
        })
      }
    }
    void start()
      .catch((error) => {
        if (!boot.signal.aborted)
          publish({ kind: "notice", status: "自动恢复未成功。" + sdkFailureMessage(error) })
      })
      .finally(() => {
        if (!boot.signal.aborted) setReady(true)
      })
    return () => {
      boot.abort()
      tasks.current?.abort()
      detach.current?.()
      bound.current = null
      void manager?.close().catch((error) => {
        if (isStorageFailure(error)) Alert.alert("账号关闭提醒", sdkFailureMessage(error))
      })
    }
  }, [manager, bind, initialServers, prepareReauth])

  // 唯一的命令入口：互斥、取消、发布反馈，最后以管理器真实的活动实例重新绑定。
  async function run(command: AccountCommand) {
    if (!manager || pending.current || !ready || manager.current()?.client !== session?.client) return false
    const task = new AbortController()
    pending.current = task
    publish({ kind: "started" })
    try {
      const result = await command(manager, task.signal)
      if (task.signal.aborted) return false
      if (result) publish(result)
      return result?.kind !== "failed"
    } catch (error) {
      if (!task.signal.aborted) publish({ kind: "failed", status: sdkFailureMessage(error) })
      return false
    } finally {
      pending.current = null
      if (!task.signal.aborted) {
        bind(manager)
        publish({ kind: "finished" })
      }
    }
  }
  const directory = useMemo<AccountDirectory | null>(
    () => manager && { list: manager.list, createAuth: manager.createAuth },
    [manager],
  )
  const isCurrent = useCallback(
    (candidate: SDKSession) => manager?.current()?.client === candidate.client,
    [manager],
  )
  useSessionLifecycle({
    manager,
    client: session?.client,
    signals,
    pending,
    bound,
    bind,
    setSession,
    publish,
    prepareReauth,
  })
  const commands = useAccountCommands({ session, signals, servers, run, checkRecovery })
  const controls: AccountControls = {
    ...feedback,
    ...commands,
    product: productSDK,
    inPlaceUpdates: startup === "product",
    directory,
    session,
    isCurrent,
    prepareReauth,
    localOnly: !!session && needsVerification(session.client),
  }
  return { manager, session, ready, generation, signals, controls }
}
