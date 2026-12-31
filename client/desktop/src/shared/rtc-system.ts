export const RTC_SYSTEM_CHANNELS = {
  sync: "desktop-next:v1:rtc-system-sync",
  clear: "desktop-next:v1:rtc-system-clear",
  action: "desktop-next:v1:rtc-system-action",
  incomingReady: "desktop-next:v1:rtc-incoming-ready",
  incomingState: "desktop-next:v1:rtc-incoming-state",
  incomingAction: "desktop-next:v1:rtc-incoming-action",
} as const
export type DesktopRTCIncoming = {
  sessionId: string
  invitationId: string
  name: string
  expiresAt: number
}
export type DesktopRTCSystemState = {
  targetId: string
  controllerId: string
  active: boolean
  incoming: DesktopRTCIncoming | null
}
export type DesktopRTCAction = {
  targetId: string
  controllerId: string
  sessionId: string
  invitationId: string
  action: "accept" | "reject" | "open"
}
