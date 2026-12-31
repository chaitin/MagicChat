import { useEffect, useRef } from "react"

export type MeetingPresence = { id: string; media_mode: "audio" | "video" }

export function MeetingPresenceSource({ origin, account, onChange }: {
  origin: string
  account: string
  onChange: (meeting: MeetingPresence | null) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const latest = useRef(onChange)
  useEffect(() => { latest.current = onChange }, [onChange])
  const service = new URL(origin).origin
  const url = new URL("/embed/presence", service)
  url.searchParams.set("embed_origin", location.origin)
  url.searchParams.set("account", account)
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== service || event.source !== frame.current?.contentWindow ||
        event.data?.kind !== "magicmeet:presence" || event.data.account !== account) return
      const meeting = event.data.meeting
      if (meeting === null) latest.current(null)
      else if (/^[a-f0-9-]{36}$/i.test(meeting?.id ?? "") && ["audio", "video"].includes(meeting.media_mode))
        latest.current({ id: meeting.id, media_mode: meeting.media_mode })
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [service, account])
  return <iframe ref={frame} title="同步进行中的会议" src={url.href} hidden
    sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" />
}
