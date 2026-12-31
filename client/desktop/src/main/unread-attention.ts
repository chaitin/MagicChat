import type { NativeImage, nativeImage } from "electron"

const BLINK_INTERVAL_MS = 500

// Windows 使用高分辨率托盘图。启动时生成一次暗图，闪烁时只切换图像。
export function windowsTrayImages(source: NativeImage, images: typeof nativeImage) {
  const normal = images.createFromBuffer(source.toPNG({ scaleFactor: 2 }))
  const dimmed = images.createEmpty()
  const size = normal.getSize()
  for (const scaleFactor of normal.getScaleFactors()) {
    const bitmap = Buffer.from(normal.toBitmap({ scaleFactor }))
    for (let offset = 3; offset < bitmap.length; offset += 4) {
      bitmap[offset] = Math.round(bitmap[offset] * 0.1)
    }
    dimmed.addRepresentation({
      buffer: bitmap,
      width: Math.round(size.width * scaleFactor),
      height: Math.round(size.height * scaleFactor),
      scaleFactor,
    })
  }
  return { normal, dimmed }
}

type Timer = ReturnType<typeof setInterval>

type Options = {
  blink?: boolean
  showDimmed(dimmed: boolean): void
  setTaskbarAttention(enabled: boolean): void
  startTimer?: (callback: () => void, intervalMs: number) => Timer
  stopTimer?: (timer: Timer) => void
}

export function createUnreadAttention(options: Options) {
  let unread = false
  let focused = false
  let dimmed = false
  let timer: Timer | null = null
  const startTimer = options.startTimer ?? setInterval
  const stopTimer = options.stopTimer ?? clearInterval

  function setUnread(hasUnread: boolean) {
    if (unread === hasUnread) return
    unread = hasUnread
    if (unread && options.blink !== false) {
      timer = startTimer(() => {
        dimmed = !dimmed
        options.showDimmed(dimmed)
      }, BLINK_INTERVAL_MS)
    } else if (!unread) {
      if (timer !== null) stopTimer(timer)
      timer = null
      dimmed = false
      if (options.blink !== false) options.showDimmed(false)
    }
    options.setTaskbarAttention(unread && !focused)
  }

  return {
    setUnread,
    setWindowFocused(isFocused: boolean) {
      if (focused === isFocused) return
      focused = isFocused
      options.setTaskbarAttention(unread && !focused)
    },
    close: () => setUnread(false),
  }
}
