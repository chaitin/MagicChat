import { useEffect, useRef, useState } from "react"
import type { MeetingNotificationPreferences } from "../../../shared/desktop"
import { NotificationSettingItem } from "@/components/settings/notification-setting-item"
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@/components/ui/item"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Button } from "@/components/ui/button"

export function MeetingNotificationSettings({
  targetId,
  disabled,
}: {
  targetId: string
  disabled: boolean
}) {
  const [value, setValue] = useState<MeetingNotificationPreferences | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const busy = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    setLoading(true)
    setError("")
    void window
      .desktop!.meetingPreferences({ targetId })
      .then((result) => {
        if (cancelled) return
        if (result.ok) setValue(result.data)
        else setError(result.error.message)
      })
      .catch(() => {
        if (!cancelled) setError("无法读取会议通知设置，请重试")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      mounted.current = false
    }
  }, [targetId, attempt])
  const save = async (change: Partial<MeetingNotificationPreferences>) => {
    if (busy.current || disabled) return
    busy.current = true
    setSaving(true)
    setError("")
    try {
      const result = await window.desktop!.meetingPreferences({ targetId, change })
      if (!mounted.current) return
      if (result.ok) setValue(result.data)
      else setError(result.error.message)
    } catch {
      if (mounted.current) setError("无法保存会议通知设置，请重试")
    } finally {
      busy.current = false
      if (mounted.current) setSaving(false)
    }
  }
  return (
    <section aria-label="会议通知设置" className="mt-3 space-y-2">
      <h3 className="text-sm font-medium">会议通知</h3>
      {loading && (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取会议通知设置…
        </p>
      )}
      {error && (
        <div role="alert" className="text-xs text-destructive">
          {error}
          {!value && (
            <Button variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              重试
            </Button>
          )}
        </div>
      )}
      {value && (
        <ItemGroup className="gap-2">
          <Item variant="outline" size="sm" className="py-2">
            <ItemContent className="min-w-0">
              <ItemTitle>接收来电</ItemTitle>
            </ItemContent>
            <ItemActions className="shrink-0">
              <Select
                value={value.receive_calls}
                disabled={disabled || loading || saving}
                onValueChange={(receive_calls) =>
                  void save({
                    receive_calls: receive_calls as MeetingNotificationPreferences["receive_calls"],
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="接收来电">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="members">聊天成员</SelectItem>
                  <SelectItem value="friends">仅好友</SelectItem>
                  <SelectItem value="nobody">不接收</SelectItem>
                </SelectContent>
              </Select>
            </ItemActions>
          </Item>
          <NotificationSettingItem
            title="免打扰"
            description="暂停会议来电提醒"
            checked={value.do_not_disturb}
            disabled={disabled || loading || saving}
            onCheckedChange={(do_not_disturb) => void save({ do_not_disturb })}
          />
          <NotificationSettingItem
            title="本设备响铃"
            description="收到会议来电时播放提示音"
            checked={value.device_ring_enabled}
            disabled={disabled || loading || saving}
            onCheckedChange={(device_ring_enabled) => void save({ device_ring_enabled })}
          />
        </ItemGroup>
      )}
      {saving && (
        <p role="status" className="text-xs text-muted-foreground">
          正在保存…
        </p>
      )}
    </section>
  )
}
