// Public projection inputs; no SDK runtime or scheduling dependencies.
type Connection = { id: string; status: string; connection_phase?: string; left_reason?: string | null; superseded_by_other_device?: boolean }
type PresenceSession = {
  id: string; status: string; ended_at?: string | null
  lease?: { session_id: string; connection_id?: string | null } | null
  connections: Connection[]; connection?: Connection | null
}

/** The lease belongs to the authenticated account, not to an arbitrary attendee. */
export function activeAccountMeeting<T extends PresenceSession>(sessions: T[]): T | null {
  return sessions.find((session) => {
    const lease = session.lease
    return session.status !== "ended" && session.status !== "preparing" && !session.ended_at &&
      lease?.session_id === session.id && !!lease.connection_id &&
      session.connections.some((connection) => connection.id === lease.connection_id &&
        connection.status !== "left" && connection.connection_phase !== "left")
  }) ?? null
}

/** Close only a previously owned connection retired for another device. */
export function meetingTakenOver(session: PresenceSession | null | undefined, ownedConnection: string | null): boolean {
  if (!session || !ownedConnection || session.status === "ended") return false
  if (session.connection && session.connection.id !== ownedConnection) return false
  const retired = session.connections.find((connection) => connection.id === ownedConnection) ?? session.connection
  if (session.connection?.id === ownedConnection && session.connection.superseded_by_other_device) return true
  return retired?.left_reason === "superseded" && retired.connection_phase === "left" &&
    !!activeAccountMeeting([session]) && session.lease?.connection_id !== ownedConnection
}
