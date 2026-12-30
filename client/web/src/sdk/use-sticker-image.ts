import { useCallback, useEffect, useRef, useState } from "react"
import type { Client, HeldSticker, StickerVariant } from "@sdk"
import { useSdk } from "./context"

type Watch = { intersecting: boolean; update: (visible: boolean) => void }
const watches = new Map<Element, Watch>()
let observer: IntersectionObserver | undefined

function visibilityChanged() {
  for (const watch of watches.values()) {
    if (watch.intersecting) watch.update(!document.hidden)
  }
}

// 整个面板和消息列表共用一个观察器，不给每个表情都注册页面监听。
function observe(node: Element, update: Watch["update"]) {
  if (!watches.size) {
    document.addEventListener("visibilitychange", visibilityChanged)
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const watch = watches.get(entry.target)
          if (!watch || watch.intersecting === entry.isIntersecting) continue
          watch.intersecting = entry.isIntersecting
          watch.update(entry.isIntersecting && !document.hidden)
        }
      })
    }
  }
  watches.set(node, { intersecting: !observer, update })
  if (observer) observer.observe(node)
  else update(!document.hidden)
  return () => {
    watches.delete(node)
    observer?.unobserve(node)
    if (!watches.size) {
      observer?.disconnect()
      observer = undefined
      document.removeEventListener("visibilitychange", visibilityChanged)
    }
  }
}

// 离屏时移除动图；同一张表情的面板、消息和预览分别持有 SDK 句柄。
export function useStickerImage(
  stickerId: string,
  variant: StickerVariant = "original"
) {
  const client = useSdk()?.client
  const target = useRef<HTMLSpanElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [image, setImage] = useState<{
    client: Client
    stickerId: string
    variant: StickerVariant
    attempt: number
    held: HeldSticker | null
  } | null>(null)

  useEffect(() => {
    const node = target.current
    if (!client || !node) return
    let pending: Promise<HeldSticker> | undefined
    function release() {
      const request = pending
      pending = undefined
      void request?.then((held) => held.release()).catch(() => undefined)
    }
    const stop = observe(node, (visible) => {
      if (!visible) {
        release()
        setImage(null)
        return
      }
      if (pending) return
      const request = client.stickers.acquireImage(stickerId, { variant })
      pending = request
      const finish = (held: HeldSticker | null) => {
        if (pending === request)
          setImage({ client, stickerId, variant, attempt, held })
      }
      void request.then(finish, () => finish(null))
    })
    return () => {
      stop()
      release()
    }
  }, [attempt, client, stickerId, variant])

  const current =
    image &&
    image.client === client &&
    image.stickerId === stickerId &&
    image.variant === variant &&
    image.attempt === attempt
      ? image
      : null
  return {
    target,
    uri: current?.held?.localUri,
    originalFallback: current?.held?.originalFallback === true,
    failed: !client || current?.held === null,
    retry: () => setAttempt((value) => value + 1),
    onError: useCallback(() => {
      if (!current?.held) return
      // 仅浏览器明确解码失败才作废该副本。普通网络失败仍沿用原重试路径。
      void current.held.release({ invalid: true }).catch(() => undefined)
      setImage({ ...current, held: null })
    }, [current]),
  }
}
