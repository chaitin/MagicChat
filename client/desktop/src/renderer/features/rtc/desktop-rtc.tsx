import { useCallback, type ReactNode } from "react"
import type { MeetingLaunchRequest } from "../../../../../shared/meeting-page"
import { usePrivateCall } from "./private-call"
import { RTCProvider } from "./rtc-provider"
export function DesktopRTC({
  targetId,
  children,
}: {
  targetId: string
  userId: string
  children: ReactNode
}) {
  const call = usePrivateCall(targetId)
  const request: MeetingLaunchRequest = useCallback(
    async <T,>(path: string): Promise<T> => {
      const r = await window.desktop!.accountData.rtc({
        targetId,
        deviceId: "launcher",
        path,
        method: "GET",
      })
      if (!r.ok) throw new Error(r.error.message)
      return r.data as T
    },
    [targetId],
  )
  return (
    <RTCProvider
      key={targetId}
      request={request}
      targetId={targetId}
      startCall={call.startCall}
      callReady={call.enabled}
    >
      {children}
      {call.view}
    </RTCProvider>
  )
}
