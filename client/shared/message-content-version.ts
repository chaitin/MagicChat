/** Versions describe public message content, independently of reactions and choices. */
export function messageContentVersion(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0
}

/** Keep a newer displayed snapshot while accepting independent metadata updates. */
export function preserveNewerMessageContent<
  T extends { body: unknown; contentVersion?: number; summary?: string },
>(current: T, incoming: T): T {
  if (messageContentVersion(current.contentVersion) <= messageContentVersion(incoming.contentVersion))
    return incoming
  return {
    ...incoming,
    body: current.body,
    contentVersion: current.contentVersion,
    ...(current.summary !== undefined ? { summary: current.summary } : {}),
  }
}
