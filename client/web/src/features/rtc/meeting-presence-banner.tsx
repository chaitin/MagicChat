import { ChevronRight, Phone, Video } from "@/components/icons"
import type { RTCSession } from "../../../../integrations/typescript/meeting-media"

export function MeetingPresenceBanner({
  meeting,
  onOpen,
}: {
  meeting: Pick<RTCSession, "id" | "media_mode"> | null
  onOpen: (id: string) => void
}) {
  if (!meeting) return null
  const Icon = meeting.media_mode === "audio" ? Phone : Video
  return (
    <button
      type="button"
      aria-label="会议进行中，查看或接管"
      onClick={() => onOpen(meeting.id)}
      className="mx-3 mb-2 flex min-h-11 w-[calc(100%-1.5rem)] items-center gap-2.5 rounded-lg bg-emerald-500/10 px-3 py-2 text-left text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400"
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 text-sm font-medium">会议进行中</span>
      <span className="shrink-0 text-xs">查看或接管</span>
      <ChevronRight className="size-3.5 shrink-0" aria-hidden />
    </button>
  )
}
