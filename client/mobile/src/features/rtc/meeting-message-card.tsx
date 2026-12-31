import { useRef } from "react"
import { Pressable } from "react-native"
import { ResourceCardContent } from "@/components/resource-card-content"
import { meetingCardPresentation } from "../../../../shared/resource-card"
import type { MeetingReference } from "@/core/message-contracts"
import { useRTCRecordAction } from "./rtc-provider"
export function MeetingMessageCard({
  reference,
  content,
  onLongPress,
}: {
  reference: MeetingReference
  content: string
  onLongPress?: () => void
}) {
  const open = useRTCRecordAction(reference.session_id)
  const held = useRef(false)
  const presentation = meetingCardPresentation(reference, content)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        open
          ? `${presentation.label}，${presentation.action}`
          : presentation.label
      }
      accessibilityState={{ disabled: !open }}
      onPressIn={() => {
        held.current = false
      }}
      onLongPress={() => {
        held.current = true
        onLongPress?.()
      }}
      onPress={() => {
        if (!held.current) open?.()
      }}
      style={{ width: "100%" }}
    >
      <ResourceCardContent
        title={presentation.label}
        presentation={open ? presentation : { ...presentation, action: "" }}
      />
    </Pressable>
  )
}
