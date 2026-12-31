import { useEffect, useRef, useState } from "react"
import { AlertCircleIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { Button } from "@/components/ui/button"
import type { OpenDocumentDetail } from "./document-navigation"

export function DocumentsPage({
  targetId,
  request,
}: {
  targetId: string
  request?: OpenDocumentDetail | null
}) {
  const container = useRef<HTMLElement>(null)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const element = container.current
    const desktop = window.desktop
    if (!element || !desktop) return
    let active = true,
      opened = false
    let scheduled: number | null = null
    let previousLayout = ""
    const bounds = () => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    }
    const update = () => {
      if (!active) return
      const covered = Array.from(
        document.querySelectorAll(
          '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"]), [role="menu"][data-state="open"], [data-native-view-overlay]',
        ),
      ).some((node) => node.getClientRects().length > 0)
      if (covered) {
        if (opened && previousLayout !== "hidden") {
          previousLayout = "hidden"
          void desktop.documents.layout({ targetId, bounds: null })
        }
        return
      }
      const currentBounds = bounds()
      const signature = JSON.stringify(currentBounds)
      if (opened && signature === previousLayout) return
      previousLayout = signature
      const operation = opened
        ? desktop.documents.layout({ targetId, bounds: currentBounds })
        : desktop.documents.open({ targetId, ...request?.document, bounds: currentBounds })
      opened = true
      void operation
        .then((result) => {
          if (active && !result.ok) setError(result.error.message)
        })
        .catch(() => {
          if (active) setError("无法打开文档，请重试")
        })
    }
    const scheduleUpdate = () => {
      if (!active || scheduled !== null) return
      scheduled = requestAnimationFrame(() => {
        scheduled = null
        update()
      })
    }
    setError("")
    const unsubscribe = desktop.documents.onOpenFailed((failure) => {
      if (active && failure.targetId === targetId) setError(failure.message)
    })
    update()
    const observer = new ResizeObserver(scheduleUpdate)
    observer.observe(element)
    const overlays = new MutationObserver(scheduleUpdate)
    overlays.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "data-native-view-overlay", "hidden", "style", "class"],
    })
    window.addEventListener("resize", scheduleUpdate)
    return () => {
      active = false
      if (scheduled !== null) cancelAnimationFrame(scheduled)
      observer.disconnect()
      overlays.disconnect()
      unsubscribe()
      window.removeEventListener("resize", scheduleUpdate)
      void desktop.documents.layout({ targetId, bounds: null })
    }
  }, [targetId, request, attempt])
  return (
    <section
      ref={container}
      aria-label="文档工作区"
      className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center bg-background"
    >
      {/* The native provider view owns the opening animation. */}
      {error && (
        <div className="flex w-full max-w-sm flex-col items-center gap-5 p-6 text-center">
          <div role="alert" aria-atomic="true" className="flex w-full flex-col items-center gap-5">
            <div
              aria-hidden="true"
              className="flex size-16 items-center justify-center rounded-2xl bg-destructive/10 text-destructive"
            >
              <HugeiconsIcon icon={AlertCircleIcon} className="size-8" />
            </div>
            <div className="flex w-full flex-col gap-2">
              <h2 className="text-base font-medium text-foreground">暂时无法打开文档</h2>
              <p className="text-sm/relaxed break-words text-muted-foreground">{error}</p>
            </div>
          </div>
          <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            重新连接
          </Button>
        </div>
      )}
    </section>
  )
}
