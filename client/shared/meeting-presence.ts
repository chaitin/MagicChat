import type { RTCSession } from "../integrations/typescript/meeting-media"

/** The lease belongs to the authenticated account, not to an arbitrary attendee. */
export function activeAccountMeeting(sessions: RTCSession[]): RTCSession | null {
  return sessions.find((session) => {
    const lease = session.lease
    return session.status !== "ended" && session.status !== "preparing" && !session.ended_at &&
      lease?.session_id === session.id && !!lease.connection_id &&
      session.connections.some((connection) => connection.id === lease.connection_id &&
        connection.status !== "left" && connection.connection_phase !== "left")
  }) ?? null
}

/** Close only a previously owned connection retired for another device. */
export function meetingTakenOver(session: RTCSession | null | undefined, ownedConnection: string | null): boolean {
  if (!session || !ownedConnection || session.status === "ended") return false
  if (session.connection && session.connection.id !== ownedConnection) return false
  const retired = session.connections.find((connection) => connection.id === ownedConnection) ?? session.connection
  if (session.connection?.id === ownedConnection && session.connection.superseded_by_other_device) return true
  return retired?.left_reason === "superseded" && retired.connection_phase === "left" &&
    !!activeAccountMeeting([session]) && session.lease?.connection_id !== ownedConnection
}

/** Read-only projection. It never joins, claims a lease, or creates media. */
export function watchActiveAccountMeeting(
  request: <T>(path: string) => Promise<T>,
  publish: (meeting: RTCSession | null) => void,
  options: { maxStaleMs?: number } = {},
) {
  let stopped = false
  let loading = false
  let queued = false
  let confirmedAt: number | undefined
  let visible = false
  const refresh = async () => {
    if (stopped) return
    if (loading) { queued = true; return }
    loading = true
    try {
      do {
        queued = false
        let offset = 0
        let meeting: RTCSession | null = null
        do {
          const page = await request<{ sessions: RTCSession[]; next_offset?: number | null }>(
            "/rtc/sessions/active?offset=" + offset,
          )
          if (stopped) return
          meeting = activeAccountMeeting(page.sessions)
          const next = page.next_offset
          if (meeting || next == null || next <= offset) break
          offset = next
        } while (!stopped)
        if (!stopped) {
          confirmedAt = Date.now()
          visible = meeting !== null
          publish(meeting)
        }
      } while (queued && !stopped)
    } catch {
      // Retain the last confirmed state across transient network failures.
    } finally { loading = false }
  }
  const timer = setInterval(() => {
    if (visible && confirmedAt !== undefined && options.maxStaleMs !== undefined &&
        Date.now() - confirmedAt >= options.maxStaleMs) {
      visible = false
      publish(null)
    }
    void refresh()
  }, 5000)
  void refresh()
  return { refresh: () => { void refresh() }, stop: () => { stopped = true; clearInterval(timer) } }
}
