import { createContext, useContext } from "react"

type RealtimeConnectionStatus =
  "connecting" | "connected" | "reconnecting" | "disconnected"
type RealtimeEventHandler = (payload: unknown) => void

export type RealtimeContextValue = {
  ready: boolean
  sendRealtimeRequest: (method: string, payload: unknown) => Promise<unknown>
  status: RealtimeConnectionStatus
  subscribeRealtimeEvent: (
    eventName: string,
    handler: RealtimeEventHandler
  ) => () => void
}

export const RealtimeContext = createContext<RealtimeContextValue | null>(null)

export function useRealtime() {
  const context = useContext(RealtimeContext)

  if (!context) {
    throw new Error("缺少实时状态上下文")
  }

  return context
}
