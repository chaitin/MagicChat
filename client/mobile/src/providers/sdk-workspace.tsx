// @refresh reset
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from "react"
import { AppState, Platform } from "react-native"
import { MessageRendering } from "@/features/conversation/messages/rendering-policy"
import type { ServerConfig } from "@/core/server-model"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { useServers } from "@/providers/server-provider"
import { XGUIOverlayHost } from "@/xgui/components/xgui-overlay-host"
import { AvatarSource, AvatarDetails } from "@/components/avatar/avatar-source"
import { ConnectionRecovery } from "@/components/navigation/connection-title"
import { MOBILE_PERF_ENABLED, recordMobilePerf } from "@/diagnostics/mobile-perf"
import { sdkAvatarLoader, sdkAvatarDetails } from "@/adapters/sdk/avatars"
import { SDKPageProvider } from "@/navigation/session-page"
import { useAccountOwner } from "@/application/session/use-account-owner"
import type { AccountControls } from "@/application/session/use-account-commands"
import type { SessionSignals } from "@/application/session/session-signals"

const Accounts = createContext<AccountControls | null>(null)
const Session = createContext<{
  session: SDKSession | null
  generation: number
  applicationCycle?: SessionSignals["applicationCycle"]
  isCurrent: (candidate: Pick<SDKSession, "client">) => boolean
} | null>(null)
const Signals = createContext<SessionSignals | null>(null)
export type { AccountControls }
export const useAccountControls = () => useContext(Accounts)
export const useSessionScope = () => useContext(Session)
const inactive = () => () => {}
const noConnection = () => "未连接"
const noError = () => false
const noPhase = () => null
export function useConnectionLabel() {
  const signals = useContext(Signals)
  const read = signals?.label ?? noConnection
  return useSyncExternalStore(signals?.subscribe ?? inactive, read, read)
}
export function useOutboxError() {
  const signals = useContext(Signals)
  const read = signals?.outboxError ?? noError
  return useSyncExternalStore(signals?.subscribe ?? inactive, read, read)
}
export function useSessionCounts(session: SDKSession) {
  const signals = useContext(Signals)
  if (!signals) throw Error("missing_session_signals")
  return useSyncExternalStore(session.client.subscribe, signals.counts, signals.counts)
}
function RecoveryTitle({ children }: PropsWithChildren) {
  const signals = useContext(Signals)
  const read = signals?.phase ?? noPhase
  const phase = useSyncExternalStore(signals?.subscribe ?? inactive, read, read)
  // 切换实例时销毁旧计时器，避免未完成的握手或同步一直转圈。
  useEffect(() => {
    if (!signals || !phase || phase === "noNetwork" || phase === "disconnected") return
    const timer = setTimeout(() => signals.timeout(phase), phase === "syncDelayed" ? 3000 : 15000)
    return () => clearTimeout(timer)
  }, [signals, phase])
  return <ConnectionRecovery.Provider value={phase}>{children}</ConnectionRecovery.Provider>
}

export function SDKWorkspaceProvider({
  children,
  enabled,
}: PropsWithChildren<{ enabled: boolean }>) {
  const { servers, isHydrated } = useServers()
  return isHydrated ? (
    <Owner enabled={enabled} servers={servers}>
      {children}
    </Owner>
  ) : null
}

// 未登录时仍禁止独立包走普通版公共头像加载器。
const emptyAvatar = async () => null
const rendering = { compactText: true, transientThumbnails: Platform.OS === "android" }

function Owner({
  children,
  servers,
  enabled,
}: PropsWithChildren<{ servers: ServerConfig[]; enabled: boolean }>) {
  const workspace = useAccountOwner(servers, enabled)
  const { manager, session } = workspace
  const load = useMemo(
    () =>
      manager && session
        ? sdkAvatarLoader(manager, session, MOBILE_PERF_ENABLED ? recordMobilePerf : undefined)
        : null,
    [manager, session],
  )
  useEffect(() => {
    if (!load || !session) return
    const stop = session.client.subscribe(({ name, data }) => {
      if (name === "avatar.changed") {
        load.profileChanged({ type: data.kind, id: data.id }, true)
      } else if (name === "profiles.changed") {
        const type = data.kind === "users" ? "user" : data.kind === "apps" ? "app" : "group"
        for (const id of data.ids) load.profileChanged({ type, id })
        for (const id of data.removed) load.profileChanged({ type, id }, true)
      } else if (name === "auth.expired" || name === "members.revoked") {
        load.invalidate()
      }
    })
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") load.invalidate()
    })
    return () => {
      sub.remove()
      stop()
      load.invalidate()
    }
  }, [load, session])
  const details = useMemo(
    () => (manager && session ? sdkAvatarDetails(manager, session) : null),
    [manager, session],
  )
  const isCurrent = useCallback(
    (candidate: Pick<SDKSession, "client">) => manager?.current()?.client === candidate.client,
    [manager],
  )
  const scope = useMemo(
    () => ({
      session,
      generation: workspace.generation,
      applicationCycle: workspace.signals?.applicationCycle,
      isCurrent,
    }),
    [session, isCurrent, workspace.generation, workspace.signals],
  )
  if (!workspace.ready) return null
  return (
    <Session.Provider value={scope}>
      <Accounts.Provider value={workspace.controls}>
        <Signals.Provider value={workspace.signals}>
          <AvatarSource.Provider value={load ?? emptyAvatar}>
            <XGUIOverlayHost key={workspace.generation}>
              <AvatarDetails.Provider value={details}>
                <RecoveryTitle>
                  <MessageRendering.Provider value={rendering}>
                    <SDKPageProvider>{children}</SDKPageProvider>
                  </MessageRendering.Provider>
                </RecoveryTitle>
              </AvatarDetails.Provider>
            </XGUIOverlayHost>
          </AvatarSource.Provider>
        </Signals.Provider>
      </Accounts.Provider>
    </Session.Provider>
  )
}
