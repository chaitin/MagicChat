import { app, clipboard, dialog, shell, type BrowserWindow } from "electron"
import { lstat, readdir } from "node:fs/promises"
import { join } from "node:path"
import { AuthFailure } from "../../shared/auth"
import {
  DESKTOP_CHANNELS as channels,
  EXTERNAL_LINKS,
  isSafeWebUrl,
  type ShortcutSettings,
} from "../../shared/desktop"
import { UpdateManager, updateCacheDirectory } from "../update-manager"
import { isTrustedReleaseUrl } from "../update-policy"
import { ShortcutManager } from "../shortcut-manager"
import { sendToRenderer } from "../renderer-messages"
import type { Accounts, Register } from "./office-host"

// 正式宿主的系统功能不属于业务请求。固定入口和目录，不允许页面调用任意方法或选择安装源。
export async function installPlatform(
  controller: Accounts,
  main: () => BrowserWindow | null,
  handle: Register,
  screenshot: () => Promise<void>,
  recordScreen: () => Promise<void>,
) {
  const root = app.getPath("userData")
  const shortcuts = new ShortcutManager(
    () => {
      const win = main()
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
    screenshot,
    async () => {
      try {
        await recordScreen()
      } catch (error) {
        await dialog.showMessageBox({
          type: "warning",
          message: "无法启动或停止录屏",
          detail:
            error instanceof AuthFailure ? error.message : "请检查系统录屏权限及录屏组件状态。",
        })
      }
    },
  )
  try {
    shortcuts.initialize((await controller.getAppSettings()).shortcuts)
  } catch {
    console.warn("快捷键注册失败，请在设置中重新选择")
  }
  const updates = new UpdateManager(
    updateCacheDirectory(root),
    (progress) => sendToRenderer(main()?.webContents, channels.updateProgress, progress),
    true,
  )
  let restart = false
  handle(channels.setShortcutSettings, async (raw) => {
    const before = shortcuts.getSettings(),
      next = raw as ShortcutSettings
    shortcuts.update(next)
    try {
      await controller.setShortcuts(next)
    } catch (error) {
      shortcuts.update(before)
      throw error
    }
    return null
  })
  handle(channels.setShortcutRecording, async (raw) => {
    if (typeof raw !== "boolean") throw new AuthFailure("invalid_input", "快捷键录入状态不正确")
    shortcuts.setRecording(raw)
    return null
  })
  handle(channels.getSystemInfo, async () => ({
    type:
      process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux",
    version: process.getSystemVersion(),
    architecture: process.arch,
  }))
  handle(channels.getStorageInfo, async () => ({ directoryPath: root }))
  handle(channels.openStorageDirectory, async () => {
    if (await shell.openPath(root)) throw new AuthFailure("storage_unavailable", "无法打开应用目录")
    return null
  })
  handle(channels.calculateStorageUsage, async () => {
    let bytes = 0
    const dirs = [root]
    while (dirs.length) {
      const dir = dirs.pop()!
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
        if (dir === root) throw new AuthFailure("storage", "无法读取应用目录")
        return []
      })
      for (const entry of entries) {
        if (entry.isDirectory()) dirs.push(join(dir, entry.name))
        else if (entry.isFile())
          bytes += (await lstat(join(dir, entry.name)).catch(() => null))?.size ?? 0
      }
    }
    return { bytes }
  })
  handle(channels.openNotificationSettings, async () => {
    const url =
      process.platform === "darwin"
        ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        : process.platform === "win32"
          ? "ms-settings:notifications"
          : null
    if (!url)
      throw new AuthFailure("notification_settings_unavailable", "请在系统设置中开启通知权限")
    await shell.openExternal(url)
    return null
  })
  handle(channels.openExternalLink, async (link) => {
    if (
      typeof link !== "string" ||
      (!(EXTERNAL_LINKS as readonly string[]).includes(link) && !isTrustedReleaseUrl(link))
    )
      throw new AuthFailure("invalid_external_link", "外部链接不受信任")
    await shell.openExternal(link)
    return null
  })
  handle(channels.openWebLink, async (link) => {
    if (!isSafeWebUrl(link)) throw new AuthFailure("invalid_web_link", "网页链接不正确")
    await shell.openExternal(link)
    return null
  })
  handle(channels.copyText, async (text) => {
    if (typeof text !== "string" || !text || text.length > 1000000)
      throw new AuthFailure("invalid_clipboard_text", "复制内容不正确")
    clipboard.writeText(text)
    return null
  })
  handle(channels.editComposer, async (action) => {
    if (action !== "copy" && action !== "paste" && action !== "cut" && action !== "delete")
      throw new AuthFailure("invalid_input", "不支持的编辑操作")
    main()!.webContents[action]()
    return null
  })
  handle(channels.checkForUpdates, () => updates.check())
  handle(channels.downloadUpdate, async () => {
    await updates.download()
    return null
  })
  handle(channels.installUpdate, async () => {
    await updates.install()
    return null
  })
  handle(channels.restartToInstallUpdate, async () => {
    if (!updates.canRestart()) throw new AuthFailure("update_not_downloaded", "请先下载更新安装包")
    restart = true
    app.quit()
    return null
  })
  return {
    getShortcuts: () => shortcuts.getSettings(),
    close: () => shortcuts.close(),
    async afterClose() {
      if (updates.canRestart()) await updates.restartToInstall(restart)
    },
  }
}
