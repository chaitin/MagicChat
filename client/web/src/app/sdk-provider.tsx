import { useEffect, useEffectEvent, useState, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { useAppInfo } from "@/lib/app-info-context"
import { ClientLoadingPage } from "@/components/client-loading-page"
import {
  RealtimeContext,
  type RealtimeContextValue,
} from "@/lib/realtime-context"
import { SdkContext } from "@/sdk/context"
import { sdkError } from "@/sdk/errors"
import { openSession, type Session } from "@/sdk/runtime"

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
  const [status, setStatus] = useState("connecting")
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
    let active = true
    let client: Session["client"] | undefined
    const expire = () => {
      if (active) onExpired()
    }
    const runtime = openSession((event) => {
      if (!active) return
      if (event.name === "auth.expired") expire()
      if (event.name === "connection.changed") setStatus(event.data)
    })
    function online() {
      void client?.setOnline(navigator.onLine).catch(() => {})
    }
    window.addEventListener("online", online)
    window.addEventListener("offline", online)
    void runtime.opened.then(
      (value) => {
        if (!active) return
        client = value.client
        online()
        setSession(value)
      },
      (e) => {
        if (!active) return
        if (e?.code === "unauthorized") expire()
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
  if (failure)
    return (
      <main role="alert" className="grid h-svh place-content-center gap-4">
        {failure}
        <button onClick={() => location.reload()}>重试</button>
      </main>
    )
  if (!session) return <ClientLoadingPage />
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
