import { StrictMode, Suspense, lazy } from "react"
import { createRoot } from "react-dom/client"
import { TaskWindowLoading, TaskWindowStartupBoundary } from "./task-window-startup"
import { StartupLoading } from "./components/loading-state"
import "./styles.css"

const AppPages = lazy(() => import("./app-pages").then(({ AppPages }) => ({ default: AppPages })))
const TrayUnread = lazy(() => import("./features/tray/tray-unread"))

const root = document.getElementById("root")
if (!root) throw new Error("页面根节点不存在")

const mediaPreviewMode = window.location.hash === "#/media-preview"
const taskWindowMode = window.location.hash === "#/task-window"

const pages = (
  <Suspense fallback={taskWindowMode ? <TaskWindowLoading /> : window.trayUnread ? null : <StartupLoading />}>
    {window.trayUnread ? (
      <TrayUnread bridge={window.trayUnread} />
    ) : (
      <AppPages mediaPreviewMode={mediaPreviewMode} taskWindowMode={taskWindowMode} />
    )}
  </Suspense>
)

createRoot(root).render(
  <StrictMode>
    {taskWindowMode ? <TaskWindowStartupBoundary>{pages}</TaskWindowStartupBoundary> : pages}
  </StrictMode>,
)
