import { participantID } from "./participant"
/** Microphones carry speech; screen-share audio keeps its own music preset. */
export function rtcMicrophonePublishOptions() {
  return {
    audioPreset: { maxBitrate: 24_000 },
    dtx: true,
    red: true,
    forceStereo: false,
  }
}

/** Camera layers shared by browser, desktop and mobile publishers. */
export function rtcCameraPublishOptions(
  quality: "360p" | "720p" = "360p",
  vp9 = false,
) {
  const preset = {
    width: 320,
    height: 180,
    aspectRatio: 16 / 9,
    // The SDK reuses these layers for an on-demand H.264 backup publication.
    encoding: { maxBitrate: 60_000, maxFramerate: 5 },
    resolution: { width: 320, height: 180, frameRate: 5 },
  }
  return {
    videoCodec: vp9 ? ("vp9" as const) : ("h264" as const),
    backupCodec: vp9
      ? {
          codec: "h264" as const,
          encoding: {
            maxBitrate: { "360p": 550_000, "720p": 1_200_000 }[quality],
            maxFramerate: 15,
          },
        }
      : (false as const),
    ...(vp9 ? { scalabilityMode: "L1T1" as const } : {}),
    simulcast: true,
    videoEncoding: {
      maxFramerate: 15,
      maxBitrate: (vp9
        ? { "360p": 300_000, "720p": 750_000 }
        : { "360p": 550_000, "720p": 1_200_000 })[quality],
    },
    videoSimulcastLayers: [preset],
  }
}

type VideoPublication = {
  trackSid?: string
  source: string
  isMuted: boolean
  isDesired: boolean
  setSubscribed(subscribed: boolean): void
  setVideoQuality?(quality: 0 | 2): void
  setVideoDimensions?(dimensions: { width: number; height: number }): void
  on?(event: "subscribed", listener: () => void): unknown
}
// The SDK caches requested quality across unsubscribe/resubscribe, while the
// SFU creates a fresh subscription. Repeating LOW alone can therefore be a no-op.
// Keep the latest layout intent and replay it when the actual track arrives.
const videoSubscriptionIntents = new WeakMap<
  VideoPublication,
  { subscribe: boolean; quality: 0 | 2 }
>()

function rememberVideoSubscription(
  publication: VideoPublication,
  subscribe: boolean,
  quality: 0 | 2,
) {
  let intent = videoSubscriptionIntents.get(publication)
  if (!intent) {
    intent = { subscribe, quality }
    videoSubscriptionIntents.set(publication, intent)
    publication.on?.("subscribed", () => {
      const current = videoSubscriptionIntents.get(publication)!
      if (!current.subscribe || !publication.isDesired) return
      if (current.quality === 0) {
        // Public API: request the same thumbnail dimensions first. This clears
        // the SDK's cached quality without requesting an intermediate HD layer.
        publication.setVideoDimensions?.({ width: 320, height: 180 })
      }
      // Restore quality-based selection (including full-size shares/main).
      publication.setVideoQuality?.(current.quality)
    })
  }
  intent.subscribe = subscribe
  intent.quality = quality
}

type AudioPublication = {
  source?: string
  isMuted?: boolean
  isDesired: boolean
  isSubscribed?: boolean
  setSubscribed(subscribed: boolean): void
}
type RemoteParticipant = {
  identity: string
  videoTrackPublications: Map<string, VideoPublication>
  audioTrackPublications: Map<string, AudioPublication>
}

export const RTC_ACTIVE_AUDIO_LIMIT = 16

/** Server speaker events cover publishers even when their audio is unsubscribed.
 * Retain the previous selection in silent gaps; a new speaker preempts it.
 * Screen-share audio remains independent of the microphone budget. */
export class RTCAudioSubscriptions {
  private previous: string[] = []
  private lastTransition = -Infinity
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  private readonly retry: (() => void) | undefined

  constructor(retry?: () => void) {
    this.retry = retry
  }

  clear() {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.previous = []
    this.lastTransition = -Infinity
  }

  private defer(now: number, settling: boolean) {
    if (!this.retry) return
    const delay = Math.max(
      1,
      this.lastTransition + (settling ? 1500 : 400) - now,
    )
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.retry?.()
    }, delay)
  }

  select(
    participants: readonly RemoteParticipant[],
    speakers: readonly { identity: string }[],
    now = Date.now(),
  ): ReadonlySet<string> {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const candidates = participants
      .filter((participant) =>
        [...participant.audioTrackPublications.values()].some(
          (publication) =>
            publication.source !== "screen_share_audio" && !publication.isMuted,
        ),
      )
      .map((participant) => participant.identity)
    const eligible = new Set(candidates)
    const limit = Math.min(candidates.length, RTC_ACTIVE_AUDIO_LIMIT)
    const speaking = new Set(speakers.map((speaker) => speaker.identity))
    const overloaded =
      [...speaking].filter((id) => eligible.has(id)).length > limit
    const validPrevious =
      this.previous.length === limit &&
      this.previous.every((id) => eligible.has(id))
    const settling = participants.some(
      (p) =>
        this.previous.includes(p.identity) &&
        [...p.audioTrackPublications.values()].some(
          (pub) =>
            pub.source !== "screen_share_audio" &&
            pub.isDesired &&
            pub.isSubscribed === false,
        ),
    )
    if (
      overloaded &&
      validPrevious &&
      (now - this.lastTransition < 400 ||
        (settling && now - this.lastTransition < 1500))
    ) {
      this.defer(now, settling)
      return new Set(this.previous)
    }
    const selected = new Set<string>()
    // Active-speaker lists are ordered by changing audio level. Preserve
    // incumbents that are still speaking instead of renegotiating on rank
    // changes when more than 16 microphones are active. New speakers still
    // immediately displace silent incumbents; silence alone keeps slots warm.
    for (const identity of [
      ...this.previous.filter((identity) => speaking.has(identity)),
      ...speakers.map((speaker) => speaker.identity),
      ...this.previous,
      ...candidates,
    ]) {
      if (selected.size === limit) break
      if (eligible.has(identity)) selected.add(identity)
    }
    if (overloaded && validPrevious) {
      // Preserve the negotiated cohort and replace at most two silent slots.
      // Keep old receivers available while the new pair establishes.
      const newcomers = [...selected]
        .filter((id) => !this.previous.includes(id))
        .slice(0, 2)
      const stable = new Set(this.previous.filter((id) => speaking.has(id)))
      for (const id of newcomers) if (stable.size < limit) stable.add(id)
      for (const id of this.previous) if (stable.size < limit) stable.add(id)
      selected.clear()
      for (const id of stable) selected.add(id)
    }
    if (
      selected.size !== this.previous.length ||
      this.previous.some((id) => !selected.has(id))
    )
      this.lastTransition = now
    this.previous = [...selected]
    if (overloaded && [...selected].some((id) => !speaking.has(id))) {
      const pending = participants.some(
        (p) =>
          selected.has(p.identity) &&
          [...p.audioTrackPublications.values()].some(
            (pub) =>
              pub.source !== "screen_share_audio" && pub.isSubscribed === false,
          ),
      )
      this.defer(now, pending)
    }
    return selected
  }
}

export function applyRTCAudioSubscriptions(
  participants: Iterable<RemoteParticipant>,
  microphones?: ReadonlySet<string>,
) {
  const changes: { publication: AudioPublication; subscribe: boolean }[] = []
  for (const participant of participants) {
    let selectedMicrophone = false
    for (const publication of participant.audioTrackPublications.values()) {
      const shared = publication.source === "screen_share_audio"
      const subscribe =
        microphones === undefined ||
        (!publication.isMuted &&
          (shared ||
            (microphones.has(participant.identity) && !selectedMicrophone)))
      if (subscribe && !shared) selectedMicrophone = true
      if (publication.isDesired !== subscribe)
        changes.push({ publication, subscribe })
    }
  }
  // Release microphone slots before requesting their replacements so a switch
  // can reuse media transceivers instead of growing the negotiated graph.
  for (const subscribe of [false, true])
    for (const change of changes)
      if (change.subscribe === subscribe)
        change.publication.setSubscribed(subscribe)
}

/** Index the roster once per business snapshot instead of searching both
 * arrays for every tile on each speaking-level update. */
export function rtcIdentityMembers<
  Member extends { user_id?: string; principal_id?: string },
>(
  members: readonly Member[],
  connections: readonly {
    identity: string
    user_id?: string
    principal_id?: string
  }[],
): Map<string, Member> {
  const users = new Map<string, { member: Member; rank: number }>()
  members.forEach((member, rank) => {
    if (!users.has(participantID(member)))
      users.set(participantID(member), { member, rank })
  })
  const identities = new Map<string, { member: Member; rank: number }>()
  for (const connection of connections) {
    const user = users.get(participantID(connection))
    const previous = identities.get(connection.identity)
    if (user && (!previous || user.rank < previous.rank))
      identities.set(connection.identity, user)
  }
  return new Map(
    [...identities].map(([identity, value]) => [identity, value.member]),
  )
}

/** Publication metadata exists before subscription. Never use .track to choose
 * the desired source: hidden shares would otherwise never become visible. */
export function rtcVideoSource(
  publications: Iterable<{ source: string; isMuted: boolean }>,
): string | null {
  const active = [...publications].filter((publication) => !publication.isMuted)
  if (active.some((publication) => publication.source === "screen_share"))
    return "screen_share"
  return active.some((publication) => publication.source === "camera")
    ? "camera"
    : null
}

/** Choose the main within the visible page using publications, before tracks
 * have arrived. Prefer shares, then remote cameras, then local preview. */
export function rtcMainVideo(
  visible: readonly {
    identity: string
    videoTrackPublications: ReadonlyMap<
      string,
      { source: string; isMuted: boolean }
    >
  }[],
  localIdentity?: string,
): string | undefined {
  const sources = visible.map((participant) => ({
    identity: participant.identity,
    source: rtcVideoSource(participant.videoTrackPublications.values()),
  }))
  return (
    sources.find(
      (p) => p.source === "screen_share" && p.identity !== localIdentity,
    ) ??
    sources.find((p) => p.source === "screen_share") ??
    sources.find(
      (p) => p.source === "camera" && p.identity !== localIdentity,
    ) ??
    sources.find((p) => p.source === "camera") ??
    sources.find((p) => p.identity !== localIdentity) ??
    sources[0]
  )?.identity
}

export type RTCVideoTarget = {
  identity: string
  source: "camera" | "screen_share"
  trackSid?: string
  quality: 0 | 2
}

export function applyRTCSubscriptions(
  participants: Iterable<RemoteParticipant>,
  visible: readonly (string | RTCVideoTarget)[],
  limit: number,
  microphones?: ReadonlySet<string>,
  mainVideo?: string,
) {
  const roster = [...participants]
  applyRTCAudioSubscriptions(roster, microphones)
  const byIdentity = new Map(roster.map((p) => [p.identity, p]))
  const requested = new Map<VideoPublication, 0 | 2>()
  const legacyIdentities = new Set(visible.filter((v) => typeof v === "string"))
  for (const target of visible) {
    if (requested.size >= limit) break
    const participant = byIdentity.get(
      typeof target === "string" ? target : target.identity,
    )
    // Local previews and avatar placeholders do not consume remote track slots.
    if (!participant) continue
    const source =
      typeof target === "string"
        ? rtcVideoSource(participant.videoTrackPublications.values())
        : target.source
    const publication = [...participant.videoTrackPublications.values()].find(
      (p) =>
        p.source === source &&
        !p.isMuted &&
        (typeof target === "string" ||
          !target.trackSid ||
          p.trackSid === target.trackSid),
    )
    if (!publication || requested.has(publication)) continue
    requested.set(
      publication,
      typeof target === "string"
        ? source === "screen_share" ||
          legacyIdentities.size === 1 ||
          participant.identity === mainVideo
          ? 2
          : 0
        : target.quality,
    )
  }
  const videos = roster.flatMap((participant) =>
    [...participant.videoTrackPublications.values()].map((publication) => ({
      publication,
      subscribe: requested.has(publication),
      quality: requested.get(publication) ?? 0,
    })),
  )
  // Update intent before SDK calls: subscription events can arrive synchronously.
  for (const { publication, subscribe, quality } of videos)
    rememberVideoSubscription(publication, subscribe, quality)
  // Release the old page first; unchanged visible tracks keep their subscription.
  for (const { publication, subscribe } of videos)
    if (!subscribe && publication.isDesired) publication.setSubscribed(false)
  // Downgrade the previous main before requesting a new HIGH camera.
  for (const target of [0, 2] as const)
    for (const { publication, subscribe, quality } of videos) {
      if (!subscribe || quality !== target) continue
      if (!publication.isDesired) publication.setSubscribed(true)
      publication.setVideoQuality?.(quality)
    }
}
