import { createContext, useContext } from "react"
import type { IntegrationClient } from "../../../../integrations/typescript/integrations"
import type { MeetingPresence } from "./meeting-presence-source"

type Launch = { url: string; enabled: boolean }
export const MeetingLaunchContext = createContext<
  | (Launch & {
      accountId?: string
      startCall?: (conversationId: string) => void
      reportError: (message: string) => void
      open: (path: string, params?: Record<string, string>) => void
      sdk?: IntegrationClient
      ongoing?: MeetingPresence | null
    })
  | null
>(null)

export function useOpenMeeting() {
  const launch = useContext(MeetingLaunchContext)
  return {
    enabled: !!launch?.enabled && !!launch?.url,
    open: (path = "/", params?: Record<string, string>) => {
      if (!launch?.enabled || !launch.url) return
      launch.open(path, params)
    },
  }
}
export function useRTCRecordAction(sessionId: string) {
  const { enabled, open } = useOpenMeeting()
  return enabled
    ? () => open("/meetings/" + encodeURIComponent(sessionId))
    : undefined
}
