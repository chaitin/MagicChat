import type { AccountDataBridge } from "./account-data"
import type { AuthResult } from "./auth"
import type { DesktopBridge, ThemePreference } from "./desktop"

export type TaskWindowContext = {
  targetId: string
  projectId: string
  taskId: string | null
  view?: "project"
  projectName?: string
}
export type TaskWindowOpenInput = Omit<TaskWindowContext, "taskId"> & {
  taskId?: string
  cardSource?: import("./sdk-compose").ChatTarget
}
export type TaskWindowChange = Pick<TaskWindowContext, "targetId" | "projectId"> & {
  removed?: true
}

export const TASK_WINDOW_CHANNELS = {
  open: "desktop-next:v1:task-window-open",
  initialize: "desktop-next:v1:task-window-initialize",
  changed: "desktop-next:v1:task-window-changed",
  notifyChanged: "desktop-next:v1:task-window-notify-changed",
  getTheme: "desktop-next:v1:task-window-get-theme",
  editText: "desktop-next:v1:task-window-edit-text",
  themeChanged: "desktop-next:v1:task-window-theme-changed",
} as const

export interface TaskWindowBridge {
  initialize(): Promise<TaskWindowContext>
  notifyChanged(): Promise<void>
  getTheme(): Promise<ThemePreference>
  editText(action: "copy" | "cut" | "paste" | "delete"): Promise<AuthResult<null>>
  onThemeChanged(callback: (theme: ThemePreference) => void): () => void
  readonly windowControls: Omit<DesktopBridge["windowControls"], "quit">
  readonly accountData: Pick<
    AccountDataBridge,
    | "getProjectTask"
    | "createProjectTask"
    | "updateProjectTask"
    | "deleteProjectTask"
    | "listProjectMembers"
    | "listProjectTaskAssignees"
    | "listProjectTaskActivities"
    | "addProjectTaskComment"
    | "uploadProjectTaskImage"
    | "readProjectTaskImage"
    | "listConversations"
    | "getContacts"
    | "openContactConversation"
    | "sendRichMessage"
    | "resolveUserNames"
  >
}

export interface TaskWindowOpener {
  open(input: TaskWindowOpenInput): Promise<AuthResult<null>>
  notifyChanged(change: TaskWindowChange): Promise<void>
  onChanged(callback: (change: TaskWindowChange) => void): () => void
}
