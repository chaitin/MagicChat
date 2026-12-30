import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { useAppInfo } from "@/lib/app-info-context"
import { ClientLoadingPage } from "@/components/client-loading-page"
import {
  RealtimeContext,
  type RealtimeContextValue,
} from "@/lib/realtime-context"
import { SdkContext } from "@/sdk/context"
import { isStorageFailure, sdkError } from "@/sdk/errors"
import { openSession, type Session } from "@/sdk/runtime"

const noSession = () => undefined
const idle = () => noSession

// 独立业务窗口和 SDK 主窗口都不建立旧版实时连接。
const inactive: RealtimeContextValue = {
  ready: false,
  status: "disconnected",
  subscribeRealtimeEvent: () => () => {},
  sendRealtimeRequest: async () => {
    throw Error("offline")
  },
}
export function WorkspaceOnly({ children }: { children: ReactNode }) {
  return (
    <RealtimeContext.Provider value={inactive}>
      {children}
    </RealtimeContext.Provider>
  )
}
export function SdkProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { setAuthenticated } = useAppInfo()
  const [session, setSession] = useState<Session>()
  const [failure, setFailure] = useState("")
  const state = session?.client.state
  const snapshot = useSyncExternalStore(
    state?.subscribe ?? idle,
    state?.current ?? noSession
  )
  const status = snapshot?.connection
  useEffect(() => {
    if (!session) return
    function updateForeground() {
      const active =
        document.visibilityState === "visible" && document.hasFocus()
      void session?.client.device.setForeground(active).catch(() => {})
    }
    updateForeground()
    document.addEventListener("visibilitychange", updateForeground)
    window.addEventListener("focus", updateForeground)
    window.addEventListener("blur", updateForeground)
    return () => {
      document.removeEventListener("visibilitychange", updateForeground)
      window.removeEventListener("focus", updateForeground)
      window.removeEventListener("blur", updateForeground)
    }
  }, [session])
  const onExpired = useEffectEvent(() => {
    setAuthenticated(false)
    navigate("/login", { replace: true })
  })
  useEffect(() => {
    if (snapshot?.lifecycle === "expired") onExpired()
  }, [snapshot?.lifecycle])
  useEffect(() => {
    let active = true
    let client: Session["client"] | undefined
    const runtime = openSession(
      (error) => {
        if (isStorageFailure(error))
          toast.error(sdkError(error), { id: "sdk-close-storage" })
        else toast.error("账号未能正常关闭，请刷新页面后重试")
      },
      () => {
        if (!active) return
        active = false
        setFailure("历史记录隔离失败，已停止聊天。请检查本地存储后重试。")
      }
    )
    function online() {
      // 恢复命令尚未返回时快照仍可能是离线。每次真实网络变化都交给 SDK 排序。
      if (client?.state.current().lifecycle === "active")
        void client.setOnline(navigator.onLine).catch(() => {})
    }
    window.addEventListener("online", online)
    window.addEventListener("offline", online)
    void runtime.opened.then(
      (value) => {
        if (!active) return
        client = value.client
        if (client.state.current().online !== navigator.onLine) online()
        setSession(value)
      },
      (e) => {
        if (!active) return
        if (
          e?.recovery === "reauthenticate" ||
          e?.code === "unauthorized" ||
          e?.code === "account_mismatch"
        )
          onExpired()
        else setFailure(sdkError(e))
      }
    )
    return () => {
      active = false
      window.removeEventListener("online", online)
      window.removeEventListener("offline", online)
      runtime.close()
    }
  }, [])
  if (failure || snapshot?.lifecycle === "failed")
    return (
      <main role="alert" className="grid h-svh place-content-center gap-4">
        {failure || "聊天服务已停止，请重新加载"}
        <button onClick={() => location.reload()}>重试</button>
      </main>
    )
  if (!session || snapshot?.lifecycle !== "active") return <ClientLoadingPage />
  return (
    <SdkContext.Provider value={session}>
      <WorkspaceOnly>
        {status === "offline" || status === "disconnected" ? (
          <div
            role="status"
            className="fixed inset-x-0 top-0 z-50 mx-auto w-fit rounded bg-background px-3 text-sm shadow"
          >
            {status === "offline"
              ? "已离线，文字消息将在联网后发送"
              : "正在重新连接"}
          </div>
        ) : null}
        {children}
      </WorkspaceOnly>
    </SdkContext.Provider>
  )
}
