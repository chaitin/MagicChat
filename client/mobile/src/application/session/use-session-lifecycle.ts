import { preferenceStrings } from "@/adapters/sdk/preferences"
import { useEffect, type RefObject } from "react"
import { AppState } from "react-native"
import { watchDefaultNetwork } from "@/adapters/sdk/runtime"
import { sdkFailureMessage } from "@/adapters/sdk/failure"
import type { SDKManager, SDKSession, SDKClient } from "@/adapters/sdk/contracts"
import { createNetworkRecovery } from "@/application/connectivity/network-recovery"
import type { SessionSignals } from "./session-signals"
import type { CommandResult } from "./account-feedback"
import { disableAutoRestore } from "./account-recovery"

export function useSessionLifecycle({
  manager,
  client,
  signals,
  pending,
  bound,
  bind,
  setSession,
  publish,
  prepareReauth,
}: {
  manager: SDKManager | null
  client?: SDKClient
  signals: SessionSignals | null
  pending: RefObject<AbortController | null>
  bound: RefObject<SDKSession | null>
  bind: (manager: SDKManager) => void
  setSession: (session: SDKSession) => void
  publish: (result: CommandResult) => void
  prepareReauth: (account: SDKSession["account"]) => boolean
}) {
  useEffect(() => {
    if (!client) return
    const report = (state: string) => {
      if ((state === "active" || state === "background") && manager?.current()?.client === client)
        void client.device.setForeground(state === "active").catch(() => {})
    }
    const sub = AppState.addEventListener("change", report)
    report(AppState.currentState)
    return () => sub.remove()
  }, [client, manager])

  // 和实例而不是资料快照绑定，资料刷新不能打断正在进行的复核。
  useEffect(() => {
    const original = bound.current
    if (!manager || !client || !signals || original?.client !== client) return
    const recovery = createNetworkRecovery({
      sdk: manager,
      session: original,
      foreground: () => AppState.currentState === "active",
      busy: () => !!pending.current,
      disconnected: () => client.state.current().connection === "disconnected",
      verified(next) {
        // 原生就绪事件可能先于 switchTo 返回，不能把已连接退回到连接中。
        signals.verified()
        setSession({ ...next })
      },
      async rejected() {
        publish({ kind: "closed", status: "身份复核失败，请重新登录。" })
        prepareReauth(original.account)
        void disableAutoRestore(preferenceStrings).catch(() => {})
        try {
          await manager.close()
        } catch (error) {
          if (bound.current?.client === client) publish({ kind: "closed", status: "身份复核失败。" + sdkFailureMessage(error) })
        }
        if (bound.current?.client === client) bind(manager)
      },
    })
    // 注册监听时平台会立即上报首值；后续网络更换即使旧连接仍显示 ready 也需要重建。
    let observedNetwork = false
    const stopNetwork = watchDefaultNetwork((available) => {
      if (bound.current?.client !== client || manager.current()?.client !== client) return
      signals.network(available)
      if (available) recovery.wake(observedNetwork)
      observedNetwork = true
    })
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") recovery.wake()
      else recovery.pause()
    })
    return () => {
      recovery.close()
      stopNetwork()
      sub.remove()
    }
  }, [manager, client, bind, signals, pending, bound, setSession, publish, prepareReauth])
}
