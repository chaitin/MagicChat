import { PhoneIcon, VideoIcon } from "lucide-react"
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import type { MeetingLaunchRequest } from "../../../../../shared/meeting-page"
import { meetingActionParams, type MeetingHomeAction } from "../../../../../shared/meeting-home"
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { MeetingNotificationSettings } from "./meeting-notification-settings"
import { MeetingPresenceBanner } from "./meeting-presence-banner"
import type { MeetingPresence } from "../../../../../integrations/typescript/integrations"

type Launch = { url: string; enabled: boolean; identity_origin?: string }
const Context = createContext<
  | (Launch & {
      callReady?: boolean
      startCall?: (conversationId: string) => void
      reportError: (message: string) => void
      targetId: string
      ongoing: MeetingPresence | null
    })
  | null
>(null)
export function RTCProvider({
  children,
  request,
  targetId,
  startCall,
  callReady,
}: {
  children: ReactNode
  request: MeetingLaunchRequest
  targetId: string
  startCall?: (conversationId: string) => void
  callReady?: boolean
}) {
  const [error, setError] = useState("")
  const [configuration, setConfiguration] = useState<{
    request: MeetingLaunchRequest
    launch: Launch
  } | null>(null)
  const launch = configuration?.request === request ? configuration.launch : null
  const presenceScope = useMemo(
    () => ({
      request,
      targetId,
      enabled: launch?.enabled,
      url: launch?.url,
      identityOrigin: launch?.identity_origin,
    }),
    [request, targetId, launch?.enabled, launch?.url, launch?.identity_origin],
  )
  const [presence, setPresence] = useState<{
    scope: typeof presenceScope
    meeting: MeetingPresence | null
  } | null>(null)
  useEffect(() => {
    if (!launch?.enabled) return
    let cancelled = false
    let revision = 0
    const stop = window.desktop?.accountData.onChanged((event) => {
      if (event.targetId !== targetId || !("meetingPresence" in event)) return
      revision++
      setPresence({ scope: presenceScope, meeting: event.meetingPresence ?? null })
    })
    const version = revision
    void request<MeetingPresence | null>("/rtc/presence")
      .then((meeting) => {
        if (!cancelled && revision === version) setPresence({ scope: presenceScope, meeting })
      })
      .catch(() => {})
    return () => {
      cancelled = true
      stop?.()
    }
  }, [request, targetId, launch?.enabled, presenceScope])
  useEffect(() => {
    if (!launch?.enabled || !launch.url) return
    // This read-only settings transport shares the account's meeting browser.
    // Warm its login/cache while the main UI is idle, without creating media.
    void window.desktop?.meetingPreferences?.({ targetId }).catch(() => {})
  }, [targetId, launch?.enabled, launch?.url, launch?.identity_origin])
  useEffect(() => {
    let cancelled = false
    let revision = 0
    const stop = window.desktop?.accountData?.onChanged((event) => {
      if (event.targetId !== targetId || !event.meetingConfiguration || cancelled) return
      revision++
      setConfiguration({ request, launch: event.meetingConfiguration })
    })
    const refresh = async () => {
      const version = ++revision
      try {
        const value = await request<Launch>("/rtc/launch")
        if (!cancelled && revision === version) setConfiguration({ request, launch: value })
      } catch {
        // Core owns configuration and refresh scheduling; a failed read has no snapshot.
      }
    }
    void refresh()
    window.addEventListener("focus", refresh)
    return () => {
      cancelled = true
      stop?.()
      window.removeEventListener("focus", refresh)
    }
  }, [request, targetId])

  return (
    <Context.Provider
      value={
        launch
          ? {
              ...launch,
              reportError: setError,
              startCall,
              callReady,
              targetId,
              ongoing:
                launch.enabled && presence?.scope === presenceScope ? presence.meeting : null,
            }
          : null
      }
    >
      {children}
      {error && <p role="alert">{error}</p>}
    </Context.Provider>
  )
}
export function RTCActiveMeetingBanner() {
  const launch = useContext(Context)
  const { open } = useOpen()
  return (
    <MeetingPresenceBanner
      meeting={launch?.ongoing ?? null}
      onOpen={(id) => open("/meetings/" + encodeURIComponent(id))}
    />
  )
}
function useOpen() {
  const launch = useContext(Context)
  return {
    enabled: !!launch?.enabled && !!launch?.url,
    open: (path = "/", params?: Record<string, string>) => {
      if (!launch?.enabled || !launch.url) return
      try {
        const base = new URL(launch.url)
        if (!["https:", "http:"].includes(base.protocol)) throw new Error("会议地址无效")
        const url = new URL(path, base)
        if (params) url.search = new URLSearchParams(params).toString()
        void window.desktop
          ?.openMeeting({
            targetId: launch.targetId,
            path: url.pathname,
            params: Object.fromEntries(url.searchParams),
          })
          .then((result) => {
            if (!result.ok) launch.reportError(result.error.message)
          })
          .catch((e) => launch.reportError((e as Error).message))
      } catch (e) {
        launch.reportError((e as Error).message)
      }
    },
  }
}
export function RTCButtons({ conversationId, type }: { conversationId: string; type: string }) {
  const { enabled } = useOpen()
  const launch = useContext(Context)
  return enabled && type === "direct" ? (
    <Button
      variant="ghost"
      size="icon"
      aria-label="语音通话"
      title="语音通话"
      disabled={launch?.callReady === false}
      onClick={() => launch?.startCall?.(conversationId)}
    >
      <PhoneIcon className="size-4" aria-hidden />
    </Button>
  ) : null
}
export function RTCMeetingMenuItems({
  conversations,
  selectedId,
}: {
  conversations: { id: string; name: string; type: string }[]
  selectedId?: string | null
}) {
  const { enabled, open } = useOpen()
  const selected = conversations.find(
    (item) => item.id === selectedId && ["direct", "group"].includes(item.type),
  )
  const launch = (media_mode: "audio" | "video") =>
    open("/", { ...(selected ? { conversation_id: selected.id } : {}), media_mode })
  return enabled ? (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <VideoIcon className="size-4" aria-hidden />
        发起会议
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem onSelect={() => launch("audio")}>
          <PhoneIcon className="size-4" aria-hidden />
          语音会议
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => launch("video")}>
          <VideoIcon className="size-4" aria-hidden />
          视频会议
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  ) : null
}

export function useRTCRecordAction(sessionId: string) {
  const { enabled, open } = useOpen()
  return enabled ? () => open("/meetings/" + encodeURIComponent(sessionId)) : undefined
}
export function RTCRecordButton({ sessionId }: { sessionId: string }) {
  const { enabled, open } = useOpen()
  if (!enabled) return null
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => open("/meetings/" + encodeURIComponent(sessionId))}
    >
      打开会议
    </Button>
  )
}
export function RTCNotificationSettings({ disabled = false }: { disabled?: boolean } = {}) {
  const launch = useContext(Context)
  if (!launch?.enabled || !launch.url) return null
  return (
    <MeetingNotificationSettings
      key={JSON.stringify([launch.targetId, launch.url, launch.identity_origin])}
      targetId={launch.targetId}
      disabled={disabled}
    />
  )
}
export function RTCSettingsButton() {
  return <RTCNotificationSettings />
}

export function useRTCModuleActions() {
  const { enabled, open } = useOpen()
  return enabled ? { openMeetings: () => open("/"), openAction: (action: MeetingHomeAction) => open("/", meetingActionParams(action)) } : null
}
