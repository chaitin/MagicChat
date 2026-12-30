import type { ThemePreference } from "./desktop"

// 独立托盘页不接收账号、会话 ID、消息内容和主窗口的媒体访问键。
export type TrayUnreadRow = {
  key: string
  title: string
  kind: "direct" | "group" | "app" | "topic"
  count: number
  avatar: boolean
}
export type TrayUnreadState = {
  rows: TrayUnreadRow[]
  theme: ThemePreference
  flashing: boolean
}
export const trayLayout = { width: 280, row: 46, chrome: 40, inset: 8, limit: 8 }
export const TRAY_UNREAD = {
  ready: "desktop-sdk:tray-ready",
  state: "desktop-sdk:tray-state",
  avatar: "desktop-sdk:tray-avatar",
  open: "desktop-sdk:tray-open",
  silence: "desktop-sdk:tray-silence",
} as const
export interface TrayUnreadBridge {
  subscribe(fn: (state: TrayUnreadState | null) => void): () => void
  avatar(key: string): Promise<string | null>
  open(key: string): void
  silence(): void
}
