import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { NotificationSettings, SdkDesktopStatus } from "../../../shared/desktop"

export function DesktopOptions() {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<NotificationSettings>()
  const [status, setStatus] = useState<SdkDesktopStatus>()
  const [saving, setSaving] = useState(false),
    [problem, setProblem] = useState("")
  const desktop = window.desktop!
  useEffect(() => {
    if (!open || !desktop.sdkDesktop) return
    let live = true
    setSettings(undefined)
    setStatus(undefined)
    setProblem("")
    void Promise.all([desktop.getAppSettings(), desktop.sdkDesktop.status()])
      .then(([prefs, info]) => {
        if (!live) return
        if (!prefs.ok || !info.ok) {
          setProblem("暂时无法读取桌面设置")
          return
        }
        setSettings(prefs.data.notifications)
        setStatus(info.data)
      })
      .catch(() => {
        if (live) setProblem("暂时无法读取桌面设置")
      })
    return () => {
      live = false
    }
  }, [desktop, open])
  async function change(next: NotificationSettings) {
    if (saving) return
    const previous = settings
    setSaving(true)
    setProblem("")
    setSettings(next)
    try {
      const result = await desktop.setNotificationSettings(next)
      if (!result.ok) throw Error()
    } catch {
      setSettings(previous)
      setProblem("通知设置未保存，请重试")
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(true)}>
        桌面设置
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>桌面设置</DialogTitle>
            <DialogDescription>
              {desktop.sdkPrimary
                ? "管理此设备的消息提醒和后台运行。"
                : "仅作用于收发候选版，不修改正式版设置。"}
            </DialogDescription>
          </DialogHeader>
          {settings && (
            <fieldset disabled={saving} className="grid gap-3 text-sm">
              {(
                [
                  ["desktopEnabled", "桌面通知"],
                  ["showMessagePreview", "显示发送人和消息摘要"],
                  ["soundEnabled", "通知提示音"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center justify-between">
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    disabled={key === "showMessagePreview" && !settings.desktopEnabled}
                    onChange={(event) => void change({ ...settings, [key]: event.target.checked })}
                  />
                </label>
              ))}
            </fieldset>
          )}
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {status && (
            <section className="grid gap-2 border-t pt-3 text-sm text-muted-foreground">
              <p>
                {!status.tray
                  ? "当前没有可用托盘，关闭主窗口会退出。"
                  : status.keep
                    ? "关闭主窗口后保留在托盘，可用托盘菜单退出。"
                    : "关闭主窗口会退出，可从托盘菜单选择后台运行。"}
              </p>
              <p>
                {!desktop.sdkPrimary && "候选版不接收正式版自动更新。"}
                升级前请先核对待发消息和草稿。
              </p>
            </section>
          )}
          <Button variant="outline" onClick={() => void desktop.windowControls.quit()}>
            {desktop.sdkPrimary ? "退出即应" : "退出候选版"}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  )
}
