import type { DesktopCapturerSource, Session } from "electron"

type DisplayMediaHandler = NonNullable<Parameters<Session["setDisplayMediaRequestHandler"]>[0]>

/** Keep physical displays ahead of app windows in the source chooser. */
export function orderDisplaySources(sources: readonly DesktopCapturerSource[]) {
  return [...sources].sort(
    (a, b) => Number(b.id.startsWith("screen:")) - Number(a.id.startsWith("screen:")),
  )
}

/** Complete custom capture requests with the media the renderer requested. */
export function createRTCDisplayMediaHandler(options: {
  platform: string
  isMainFrame: (frame: Parameters<DisplayMediaHandler>[0]["frame"]) => boolean
  selectSource: () => Promise<DesktopCapturerSource | undefined>
  onSelectionError?: (error: unknown) => void
}): DisplayMediaHandler {
  return async (request, callback) => {
    let completed = false
    const complete: typeof callback = (streams) => {
      if (completed) return
      completed = true
      try {
        callback(streams)
      } catch {
        // Chromium may have retired the request while the chooser was open.
        // Its one-shot callback must never be invoked again from error cleanup.
      }
    }
    if (!options.isMainFrame(request.frame)) {
      complete({})
      return
    }
    try {
      const source = await options.selectSource()
      if (!source || !options.isMainFrame(request.frame)) {
        complete({})
        return
      }
      complete({
        video: source,
        ...(request.audioRequested && options.platform === "win32"
          ? { audio: "loopback" as const }
          : {}),
      })
    } catch (error) {
      complete({})
      if (options.isMainFrame(request.frame)) options.onSelectionError?.(error)
    }
  }
}
