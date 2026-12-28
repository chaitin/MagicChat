import { preferenceStrings } from "@/adapters/sdk/preferences"
import { useServers } from "@/providers/server-provider"
import type { AccountDirectory, SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import type { ServerConfig } from "@/core/server-model"
import type { AccountAction } from "./accounts"
import { exitAccount, type ConfirmExit } from "./account-exit"
import { activateWorkspaceAccount, disableAutoRestore, endWorkspaceSession } from "./account-recovery"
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
  const disableAuto = () => disableAutoRestore(preferenceStrings)
  function activate(server: ServerConfig, action: AccountAction) {
    return run(async (sdk, signal) => {
      const { session: next, server: match } = await activateWorkspaceAccount({
        sdk,
        storage: preferenceStrings,
        server,
        servers,
        action,
        signal,
        wasOffline: client?.state.current().online === false,
        checkRecovery,
      })
      if (signal.aborted || sdk.current()?.client !== next.client) return
      selectServer(match.id)
      markServerAsRecentlyUsed(match.id)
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
        offline: () => client?.state.current().online === false,
        storage: preferenceStrings,
      })
      if (!result || signal.aborted) return
      return result.closed
        ? { kind: "closed", status: result.status }
        : { kind: "notice", status: result.status }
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
      await deactivationActions(sdk, session, signal).submit(email, code, disableAuto)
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
    async setDiagnosticOnline(online: boolean) {
      if (!signals || !client) throw Error("account_changed")
      await client.setOnline(online)
    },
    inspectOutbox,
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
