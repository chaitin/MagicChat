import AsyncStorage from "@react-native-async-storage/async-storage"
import { useServers } from "@/providers/server-provider"
import type { AccountDirectory, SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import type { ServerConfig } from "@/core/server-model"
import { needsVerification, serverForAccount, type AccountAction } from "./accounts"
import { exitAccount, type ConfirmExit } from "./account-exit"
import { activateWorkspaceAccount, autoKey, disableAutoRestore, endWorkspaceSession, rememberSession } from "./account-recovery"
import { sdkFailureMessage } from "@/adapters/sdk/failure"
import { deactivationActions } from "./deactivation"
import { pendingSummary, queueDescription } from "@/application/delivery/outbox"
import type { SessionSignals } from "./session-signals"
import type { AccountFeedback, CommandResult } from "./account-feedback"

export type AccountCommand = (sdk: SDKManager, signal: AbortSignal) => Promise<CommandResult | void>

type CommandContext = {
  session: SDKSession | null
  servers: ServerConfig[]
  signals: SessionSignals | null
  run: (command: AccountCommand) => Promise<boolean>
  checkRecovery: (manager: SDKManager, session: SDKSession) => Promise<void>
}

export function useAccountCommands({ session, servers, signals, run, checkRecovery }: CommandContext) {
  const { selectServer, markServerAsRecentlyUsed } = useServers()
  const client = session?.client
  const disableAuto = () => disableAutoRestore(AsyncStorage)
  function activate(server: ServerConfig, action: AccountAction, remember?: boolean) {
    return run(async (sdk, signal) => {
      const {
        session: next,
        server: match,
        automatic: keep,
      } = await activateWorkspaceAccount({
        sdk,
        storage: AsyncStorage,
        server,
        servers,
        action,
        remember,
        signal,
        wasOffline: signals?.link() === "offline",
        checkRecovery,
      })
      if (signal.aborted || sdk.current()?.client !== next.client) return
      selectServer(match.id)
      markServerAsRecentlyUsed(match.id)
      if (remember && !keep) {
        try {
          await rememberSession(AsyncStorage, sdk, next)
        } catch (error) {
          return { kind: "failed", status: sdkFailureMessage(error), disableAuto: true }
        }
      }
      if (sdk.current()?.client === next.client) return { kind: "automatic", enabled: keep || remember === true }
    })
  }
  function allowAuto(allow: boolean) {
    return run(async (sdk) => {
      if (allow && session) await rememberSession(AsyncStorage, sdk, session)
      else await disableAuto()
      if (sdk.current()?.client === client) return { kind: "automatic", enabled: allow && !!session }
    })
  }
  function signOut(account: SDKSession["account"], confirm: ConfirmExit) {
    return run(async (sdk, signal) => {
      const result = await exitAccount({
        sdk,
        servers,
        session,
        account,
        confirm,
        signal,
        checkRecovery,
        offline: () => signals?.link() === "offline",
        clearAuto: async (key) => {
          if (session?.account.key === key || (await AsyncStorage.getItem(autoKey)) === key)
            await disableAuto()
        },
      })
      if (!result || signal.aborted) return
      if ("server" in result && result.server) {
        selectServer(result.server.id)
        markServerAsRecentlyUsed(result.server.id)
      }
      return result.closed
        ? { kind: "closed", status: result.status }
        : { kind: "notice", status: result.status }
    })
  }
  function relogin() {
    return run(async (sdk, signal) => {
      if (!session || needsVerification(session.client)) throw Error("account_mismatch")
      const server = serverForAccount(servers, session.account)
      if (!server) throw Error("invalid_server")
      // 不借用后来选择的服务器，关闭时保留本机登录和草稿。
      selectServer(server.id)
      const { status: message } = await endWorkspaceSession(sdk, session, false, disableAuto)
      if (signal.aborted || sdk.current()) return
      return {
        kind: "closed",
        status: message === "已关闭并保留登录。" ? "" : message,
        reauth: { serverId: server.id, url: server.url, email: session.account.user.email?.trim() ?? "" },
      }
    })
  }
  function closeSession() {
    return run(async (sdk) => {
      if (!session) return
      const { status } = await endWorkspaceSession(sdk, session, false, disableAuto)
      return { kind: "closed", status }
    })
  }
  function deactivate(email: string, code: string) {
    return run(async (sdk, signal) => {
      if (!session) throw Error("account_mismatch")
      let cleared = false
      try {
        await deactivationActions(sdk, session, signal).submit(email, code, async () => {
          await disableAuto()
          cleared = true
        })
      } catch (error) {
        return { kind: "failed", status: sdkFailureMessage(error), disableAuto: cleared }
      }
      if (!sdk.current()) return { kind: "closed", status: "当前账号已注销。" }
    })
  }
  function inspectOutbox() {
    return run(async (sdk, signal) => {
      if (!client || !signals) return
      const revision = signals.outboxRevision()
      const result = await pendingSummary(client.messages)
      if (signal.aborted || sdk.current()?.client !== client || revision !== signals.outboxRevision()) return
      if (!result.failed && !result.waiting && !result.limited) signals.confirmEmpty(revision)
      return { kind: "notice", status: queueDescription(result) }
    })
  }
  async function requestDeactivationCode(email: string) {
    let retry: number | undefined
    await run(async (sdk, signal) => {
      if (!session) throw Error("account_mismatch")
      retry = await deactivationActions(sdk, session, signal).requestCode(email)
    })
    return retry
  }
  return {
    runCheck: (check: (signal: AbortSignal) => Promise<void>) => run((_, signal) => check(signal)),
    relogin,
    inspectOutbox,
    allowAuto,
    activate,
    signOut,
    closeSession,
    deactivate,
    requestDeactivationCode,
  }
}

export type AccountControls = ReturnType<typeof useAccountCommands> &
  AccountFeedback & {
    product: boolean
    inPlaceUpdates: boolean
    directory: AccountDirectory | null
    session: SDKSession | null
    localOnly: boolean
    isCurrent: (candidate: SDKSession) => boolean
    prepareReauth: (account: SDKSession["account"]) => boolean
  }
