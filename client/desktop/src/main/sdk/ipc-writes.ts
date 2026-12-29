import { ACCOUNT_DATA_CHANNELS as data } from "../../shared/account-data.ts"
import { AuthFailure } from "../../shared/auth.ts"
import { DESKTOP_CHANNELS as shell } from "../../shared/desktop.ts"
import { WRITE_CHANNELS as chat } from "../../shared/sdk-compose.ts"
import { MEDIA_SDK as media } from "../../shared/sdk-media.ts"
import { OFFICE as office } from "../../shared/sdk-office.ts"
import { CHAT_TOOLS } from "../../shared/sdk-tools.ts"
import { projectWrites } from "../business/project-writes.ts"
import { sdkWriteNeedsReview } from "../../../../shared/sdk-write.ts"

// Main 是主窗、独立项目窗和任务窗共同的受理边界。不能只等待某个 preload 的 Promise。
const mutations = new Set<string>([
  CHAT_TOOLS.manage,
  CHAT_TOOLS.sendSticker,
  CHAT_TOOLS.stickerEdit,
  chat.edit,
  chat.quote,
  chat.flush,
  chat.submit,
  chat.resolve,
  chat.retry,
  chat.deleteFailed,
  chat.read,
  chat.revoke,
  chat.reedit,
  chat.react,
  chat.vote,
  chat.forward,
  chat.topic,
  chat.rich,
  media.send,
  media.copyImage,
  media.clear,
  office.open,
  office.shareContact,
  office.createGroup,
  office.editGroup,
  office.editApp,
  office.avatar,
  ...projectWrites,
  data.updateProfile,
  data.uploadProfileAvatar,
  data.invalidateAvatar,
  data.sendRichMessage,
  data.openContactConversation,
  shell.setNotificationSettings,
  shell.setTheme,
  shell.setContentZoom,
  shell.setShortcutSettings,
])
export function isWrite(channel: string, input: unknown) {
  return (
    mutations.has(channel) ||
    (channel === office.secret && (input as { rotate?: boolean })?.rotate === true)
  )
}

export function isUnconfirmedWrite(error: unknown) {
  const review = sdkWriteNeedsReview(error)
  if (review !== undefined) return review
  // 应用传输和旧宿主仅提供派发状态，保留明确拒绝的业务错误码。
  const { code, outcome } = (error ?? {}) as { code?: string; outcome?: string }
  return (
    outcome === "unknown" &&
    !(
      typeof code === "string" &&
      (code.startsWith("invalid_") ||
        [
          "forbidden",
          "not_found",
          "unauthorized",
          "conversation_unavailable",
          "message_unavailable",
          "attachment_unavailable",
          "draft_changed",
          "not_failed",
          "rate_limited",
        ].includes(code))
    )
  )
}
export function createWriteBarrier() {
  const pending = new Set<Promise<unknown>>()
  let phase: "open" | "freezing" | "sealed" = "open"
  let failed = false
  return {
    async run<T>(channel: string, input: unknown, work: () => Promise<T>) {
      // 已在主窗发出、尚在 IPC 途中的最后一次草稿编辑，在握手完成前仍然接收。
      if (
        phase === "sealed" ||
        (phase === "freezing" && channel !== chat.edit && channel !== chat.flush)
      )
        throw new AuthFailure("closed", "正在退出，未提交新操作")
      if (!isWrite(channel, input)) return work()
      const task = Promise.resolve().then(work)
      pending.add(task)
      try {
        return await task
      } catch (error) {
        if (phase !== "open") failed = true
        throw error
      } finally {
        pending.delete(task)
      }
    },
    freeze() {
      if (phase === "open") phase = "freezing"
    },
    async drain() {
      phase = "sealed"
      const results = await Promise.allSettled([...pending])
      return !failed && results.every((result) => result.status === "fulfilled")
    },
  }
}
export type WriteBarrier = ReturnType<typeof createWriteBarrier>
