import type { DesktopBridge } from "../shared/desktop"
import type { MediaPreviewBridge } from "../shared/media"

declare global {
  interface Window {
    trayUnread?: import("../shared/tray-unread").TrayUnreadBridge
    desktop?: DesktopBridge
    mediaPreview?: MediaPreviewBridge
    taskWindow?: import("../shared/task-window").TaskWindowBridge
  }
}
