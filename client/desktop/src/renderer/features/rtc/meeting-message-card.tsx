import { ResourceCardContent } from "@/components/resource-card-content"
import { meetingCardPresentation } from "../../../../../shared/resource-card"
import type { MeetingReference } from "../../../../../shared/meeting-reference"
import { useRTCRecordAction } from "./rtc-provider"
export function MeetingMessageCard({
  reference,
  content,
}: {
  reference: MeetingReference
  content: string
}) {
  const open = useRTCRecordAction(reference.session_id)
  const presentation = meetingCardPresentation(reference, content)
  return (
    <button
      type="button"
      onClick={open}
      disabled={!open}
      aria-label={open ? `${presentation.label}，${presentation.action}` : presentation.label}
      className="block max-w-full cursor-pointer rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
    >
      <ResourceCardContent
        title={presentation.label}
        presentation={open ? presentation : { ...presentation, action: "" }}
      />
    </button>
  )
}
