import { useCallback, useEffect, useRef } from "react"

export type PlaySticker = (playing: boolean) => void

// 一个面板只保留一个预览计时器；离开、滚动、切标签或窗口失焦都会撤销。
export function useStickerHover() {
  // 播放状态只放在单元格内，移入、移出不让整个网格重新渲染。
  const active = useRef<PlaySticker | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const hover = useCallback((next: PlaySticker | null) => {
    if (next === active.current) return
    window.clearTimeout(timer.current)
    active.current?.(false)
    active.current = next
    if (next) timer.current = window.setTimeout(() => next(true), 100)
  }, [])
  useEffect(() => {
    const stop = () => hover(null)
    window.addEventListener("blur", stop)
    document.addEventListener("visibilitychange", stop)
    return () => {
      window.clearTimeout(timer.current)
      active.current = null
      window.removeEventListener("blur", stop)
      document.removeEventListener("visibilitychange", stop)
    }
  }, [hover])
  return hover
}
