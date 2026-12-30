import { normalizeMeetingCard } from "./meeting-reference.ts"

/** A delayed page may refresh metadata, but cannot reopen or downgrade a card. */
export function preserveMeetingCardBody(current: unknown, incoming: unknown): boolean {
  const previous = normalizeMeetingCard(current)
  const next = normalizeMeetingCard(incoming)
  return Boolean(
    previous &&
      next &&
      previous.rtc.session_id === next.rtc.session_id &&
      (previous.rtc.version > next.rtc.version ||
        (previous.rtc.purpose === "session_ended" && next.rtc.purpose !== "session_ended")),
  )
}
