import { PhoneIcon, VideoIcon } from "@/components/icons"
import { integrationErrorMessage } from "../../../../shared/integration-error"
import {
  MeetingLaunchContext as Context,
  useOpenMeeting as useOpen,
} from "./rtc-launch-context"
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { MeetingNotificationSettings } from "./meeting-notification-settings"
import type { IntegrationClient } from "../../../../integrations/typescript/integrations"
import { MeetingFrame } from "./meeting-frame"
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import {
  MeetingPresenceSource,
  type MeetingPresence,
} from "./meeting-presence-source"
import { MeetingPresenceBanner } from "./meeting-presence-banner"
import { ClientDataContext } from "@/lib/client-data-context"

type Launch = { url: string; enabled: boolean }
type PresenceScope = {
  sdk: IntegrationClient | null
  account: string | undefined
  url: string | undefined
  enabled: boolean | undefined
}
export function RTCProvider({
  children,
  sdk,
  startCall,
}: {
  children: ReactNode
  sdk: IntegrationClient | null
  startCall?: (conversationId: string) => void
}) {
  const [error, setError] = useState("")
  const [configuration, setConfiguration] = useState<{
    sdk: IntegrationClient | null
    launch: Launch
  } | null>(null)
  const [page, setPage] = useState<{
    id: number
    sdk: IntegrationClient | null
    url: string
    active: boolean
    kind?: "call"
    closing?: boolean
    handoff?: boolean
    next?: { id: number; url: string; kind?: "call" }
  } | null>(null)
  const pageSequence = useRef(0)
  const account = useContext(ClientDataContext)?.me.id
  const [presence, setPresence] = useState<{
    scope: PresenceScope
    meeting: MeetingPresence | null
  } | null>(null)
  const launch =
    configuration && configuration.sdk === sdk ? configuration.launch : null
  // A new service/account or a disable/re-enable cycle requires fresh presence.
  const presenceScope = useMemo(
    () => ({ sdk, account, url: launch?.url, enabled: launch?.enabled }),
    [sdk, account, launch?.url, launch?.enabled]
  )
  useEffect(() => {
    if (!launch?.enabled || !launch.url) return
    const link = document.createElement("link")
    link.rel = "preconnect"
    link.href = new URL(launch.url).origin
    document.head.append(link)
    return () => link.remove()
  }, [launch?.enabled, launch?.url])
  useEffect(() => {
    if (!sdk) return
    let cancelled = false
    const stop = sdk.subscribe((event) => {
      if (event.name === "integrations.changed" && !cancelled) {
        if (event.data.meetingError) return
        const launch = event.data.meetings
        setConfiguration(launch ? { sdk, launch } : null)
      }
    })
    void sdk.modules.watch().catch(() => {})
    const focus = () => {
      void sdk.modules.setForeground(true).catch(() => {})
    }
    window.addEventListener("focus", focus)
    return () => {
      cancelled = true
      stop()
      window.removeEventListener("focus", focus)
    }
  }, [sdk])
  const openPage = (
    path: string,
    params?: Record<string, string>,
    kind?: "call"
  ) => {
    if (!sdk) return
    void sdk.meetings
      .open({ path, params })
      .then(({ url }) => {
        const id = ++pageSequence.current
        setPage((current) => {
          if (current?.sdk === sdk && (current.closing || current.handoff))
            return { ...current, next: { id, url, kind } }
          return current?.sdk === sdk && (current.active || current.url === url)
            ? current
            : { id, sdk, url, active: false, kind }
        })
      })
      .catch((reason) =>
        setError(integrationErrorMessage(reason, "打开会议失败"))
      )
  }
  const incomingCall = useRef<string | null>(null)

  return (
    <Context.Provider
      value={
        launch
          ? {
              ...launch,
              sdk: sdk ?? undefined,
              accountId: account,
              startCall,
              ongoing:
                !launch.enabled || (page?.sdk === sdk && page.active)
                  ? null
                  : presence?.scope === presenceScope
                    ? presence.meeting
                    : null,
              reportError: setError,
              open: openPage,
            }
          : null
      }
    >
      {children}
      {account && launch?.enabled && (
        <MeetingPresenceSource
          key={JSON.stringify([account, launch.url])}
          origin={launch.url}
          account={account}
          onChange={(meeting) => setPresence({ scope: presenceScope, meeting })}
          onIncoming={(call) => {
            const key = call
              ? JSON.stringify([account, launch.url, call.id])
              : null
            if (key === incomingCall.current) return
            incomingCall.current = key
            if (call)
              openPage(
                "/meetings/" + encodeURIComponent(call.id),
                undefined,
                "call"
              )
          }}
        />
      )}
      {page?.sdk === sdk && (
        <MeetingFrame
          key={page.id}
          url={page.url}
          kind={page.kind}
          onClose={() =>
            setPage((current) =>
              current?.id === page.id
                ? current.next
                  ? { ...current.next, sdk, active: false }
                  : null
                : current
            )
          }
          onClosing={(closing) =>
            setPage((current) =>
              current?.id === page.id && current.closing !== closing
                ? { ...current, closing }
                : current
            )
          }
          onHandoff={(handoff) =>
            setPage((current) => {
              if (current?.id !== page.id) return current
              if (
                !handoff &&
                !current.closing &&
                !current.active &&
                current.next
              )
                return { ...current.next, sdk, active: false }
              return { ...current, handoff }
            })
          }
          onActivity={(active) =>
            setPage((current) =>
              current?.sdk === sdk && current.url === page.url
                ? { ...current, active }
                : current
            )
          }
        />
      )}
      {page?.sdk === sdk && (page.closing || page.handoff) && page.next && (
        <p
          role="status"
          className="fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-lg border bg-background px-4 py-2 text-sm shadow-lg"
        >
          {page.handoff
            ? "正在转移会议，随后打开新会议…"
            : "正在结束上次会议，随后打开新会议…"}
        </p>
      )}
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
export function RTCButtons({
  conversationId,
  type,
}: {
  conversationId: string
  type: string
}) {
  const { enabled, open } = useOpen()
  const launch = useContext(Context)
  return enabled && type === "direct" ? (
    <Button
      variant="ghost"
      size="icon"
      aria-label="语音通话"
      title="语音通话"
      onClick={() =>
        launch?.startCall
          ? launch.startCall(conversationId)
          : open("/calls/new", {
              conversation_id: conversationId,
              media_mode: "audio",
              ...(launch?.accountId ? { account_id: launch.accountId } : {}),
            })
      }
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
    (item) => item.id === selectedId && ["direct", "group"].includes(item.type)
  )
  const launch = (media_mode: "audio" | "video") =>
    open("/", {
      ...(selected ? { conversation_id: selected.id } : {}),
      media_mode,
    })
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
export function RTCNotificationSettings() {
  const launch = useContext(Context)
  if (!launch?.enabled || !launch.url || !launch.sdk) return null
  return <MeetingNotificationSettings key={launch.url} sdk={launch.sdk} />
}
export function RTCSettingsButton() {
  return <RTCNotificationSettings />
}
