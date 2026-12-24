import type { ActiveAccount, createAccountManager, createAuth } from "../../../sdk/hosts/mobile"
import type { SpeechSocket } from "./bridge"

// 原生入口只扩展平台能力。账号的打开、交接、关闭始终由同一个 SDK 管理器负责。
export type MobileSession = ActiveAccount & { createSpeechSocket?: () => SpeechSocket }
export type MobileManager = Pick<
  ReturnType<typeof createAccountManager>,
  | "getSavedAccount"
  | "list"
  | "login"
  | "restore"
  | "switchTo"
  | "remove"
  | "close"
  | "logout"
  | "logoutSaved"
> & {
  current(): MobileSession | null
  canOpenOffline?(key: string): Promise<boolean>
  createAuth: typeof createAuth
}
