import type { RTCVideoTarget } from "./rtc-subscriptions"
import { rtcVideoSource } from "@/domain/rtc/rtc-subscriptions"

type VideoParticipant = {
  identity: string
  isSpeaking: boolean
  videoTrackPublications: ReadonlyMap<
    string,
    { source: string; isMuted: boolean }
  >
}

/** Select from publication metadata, including tracks not yet subscribed. */
export function rtcMobileVideoLayout<T extends VideoParticipant>(
  participants: readonly T[],
  speakerView: boolean,
  page: number,
  activeSpeaker?: string,
) {
  const ordered = [...participants].sort(
    (a, b) =>
      Number(
        rtcVideoSource(b.videoTrackPublications.values()) === "screen_share",
      ) -
        Number(
          rtcVideoSource(a.videoTrackPublications.values()) === "screen_share",
        ) ||
      (speakerView
        ? Number(b.identity === activeSpeaker) -
            Number(a.identity === activeSpeaker) ||
          Number(b.isSpeaking) - Number(a.isSpeaking)
        : 0),
  )
  const pages = speakerView ? 1 : Math.max(1, Math.ceil(ordered.length / 9))
  const current = Math.max(0, Math.min(page, pages - 1))
  return {
    page: current,
    pages,
    visible: speakerView
      ? ordered.slice(0, 1)
      : ordered.slice(current * 9, (current + 1) * 9),
  }
}

type PresentationParticipant = {
  identity: string
  videoTrackPublications: ReadonlyMap<
    string,
    {
      source: string
      isMuted: boolean
      trackSid?: string
    }
  >
}

export type RTCVideoTile<P> = {
  key: string
  participant: P
  source: "camera" | "screen_share"
  trackSid?: string
}

function tile<P extends PresentationParticipant>(
  participant: P,
  source: RTCVideoTile<P>["source"],
): RTCVideoTile<P> {
  const publication = [...participant.videoTrackPublications.values()].find(
    (p) => p.source === source && !p.isMuted,
  )
  return {
    key: JSON.stringify([participant.identity, source]),
    participant,
    source,
    trackSid: publication?.trackSid,
  }
}

/** Select from publication metadata, including tracks not yet subscribed.
 * The shared content and presenter's camera never depend on the people page.
 * Layout positions, rather than participant identities, own video quality. */
export function rtcPresentationLayout<P extends PresentationParticipant>(
  participants: readonly P[],
  options: {
    localIdentity?: string
    page?: number
    peoplePage?: number
    peopleLimit?: number
    selectedShare?: string
    pinnedCamera?: { shareKey: string; identity: string }
    peopleHidden?: boolean
    galleryOnly?: boolean
    /** Remote subscriptions reserved outside the gallery while a share loads. */
    reservedRemoteVideos?: number
    speakerView?: boolean
    activeSpeaker?: string
  } = {},
) {
  const cameras = participants.map((p) => tile(p, "camera"))
  const shares = participants
    .filter((p) =>
      [...p.videoTrackPublications.values()].some(
        (publication) =>
          publication.source === "screen_share" && !publication.isMuted,
      ),
    )
    .map((p) => tile(p, "screen_share"))
  const share = options.galleryOnly
    ? undefined
    : shares.find((s) => s.key === options.selectedShare) ?? shares[0]
  let focus: RTCVideoTile<P> | undefined
  let thumbnails: RTCVideoTile<P>[] = []
  let grid: RTCVideoTile<P>[] = []
  let pages = 1
  let page = 0
  if (share) {
    focus =
      cameras.find(
        (c) =>
          c.participant.identity === options.pinnedCamera?.identity &&
          options.pinnedCamera?.shareKey === share.key,
      ) ?? share
    const presenter = cameras.find((c) => c.participant === share.participant)!
    const fixed =
      focus === share
        ? [presenter]
        : [share, ...(focus === presenter ? [] : [presenter])]
    const rest = cameras.filter((c) => c !== focus && c !== presenter)
    // At most nine displayed tracks, including the focus and fixed tiles.
    const limit = Math.max(
      fixed.length + 1,
      Math.min(8, options.peopleLimit ?? 4),
    )
    const perPage = limit - fixed.length
    pages = Math.max(1, Math.ceil(rest.length / perPage))
    page = Math.max(0, Math.min(options.peoplePage ?? 0, pages - 1))
    thumbnails = options.peopleHidden
      ? []
      : [...fixed, ...rest.slice(page * perPage, (page + 1) * perPage)]
  } else {
    const ordered = options.speakerView
      ? [...cameras].sort(
          (a, b) =>
            Number(b.participant.identity === options.activeSpeaker) -
            Number(a.participant.identity === options.activeSpeaker),
        )
      : cameras
    const perPage = options.speakerView ? Math.max(1, Math.min(8, options.peopleLimit ?? 3)) : 9
    if (options.speakerView && ordered.length > 1) {
      focus = ordered[0]
      const rest = ordered.slice(1)
      pages = Math.max(1, Math.ceil(rest.length / perPage))
      page = Math.max(0, Math.min(options.peoplePage ?? 0, pages - 1))
      thumbnails = rest.slice(page * perPage, (page + 1) * perPage)
    } else {
      pages = Math.max(1, Math.ceil(ordered.length / perPage))
      page = Math.max(0, Math.min(options.page ?? 0, pages - 1))
      grid = ordered.slice(page * perPage, (page + 1) * perPage)
    }
    if (options.reservedRemoteVideos) {
      const remoteLimit = Math.max(0, 9 - options.reservedRemoteVideos)
      let remoteCameras = 0
      // Keep the original page boundaries. Local previews and placeholders do
      // not spend a remote subscription, so they need no reserved tile.
      grid = grid.filter((camera) => {
        const remoteCamera =
          camera.participant.identity !== options.localIdentity &&
          [...camera.participant.videoTrackPublications.values()].some(
            (p) => p.source === "camera" && !p.isMuted,
          )
        return !remoteCamera || remoteCameras++ < remoteLimit
      })
    }
  }
  const visible = focus ? [focus, ...thumbnails] : grid
  const main =
    focus ??
    grid.find(
      (c) =>
        [...c.participant.videoTrackPublications.values()].some(
          (p) => p.source === "camera" && !p.isMuted,
        ) && c.participant.identity !== options.localIdentity,
    ) ??
    grid.find((c) =>
      [...c.participant.videoTrackPublications.values()].some(
        (p) => p.source === "camera" && !p.isMuted,
      ),
    ) ??
    grid[0]
  const targets: RTCVideoTarget[] = visible.map((c) => ({
    identity: c.participant.identity,
    source: c.source,
    ...(c.trackSid ? { trackSid: c.trackSid } : {}),
    quality: c === main || c.source === "screen_share" ? 2 : 0,
  }))
  return { shares, share, focus, thumbnails, grid, targets, pages, page }
}
