import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { ReadBridge, ReadMove, ReadPage, ReadQuery } from "../../../shared/sdk-chat"
import type { ChatTarget } from "../../../shared/sdk-compose"

type Direction = ReadMove["direction"]
type Move = { direction: Direction; query: ReadQuery; anchor?: HTMLElement; offset: number }

function scrollToLatest(el: HTMLElement) {
  el.scrollTo({
    top: el.scrollHeight,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  })
}

export function useChatViewport(
  area: RefObject<HTMLDivElement | null>,
  query: ReadQuery,
  page: ReadPage | undefined,
  target: ChatTarget,
  move: ReadBridge["move"],
  report: (error: Error) => void,
) {
  const [away, setAway] = useState(false)
  const [loadingBefore, setLoading] = useState(false)
  const [beforeMessagesError, setError] = useState(false)
  const atBottom = useRef(true),
    initialized = useRef(false),
    lastScroll = useRef(0),
    direction = useRef(0)
  const pending = useRef<Move | null>(null)
  const latest = query.mode === "latest"
  function measure(el: HTMLDivElement) {
    lastScroll.current = el.scrollTop
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 1
    setAway(!atBottom.current)
  }
  function shift(next: Direction) {
    const el = area.current
    if (
      !el ||
      !page?.messages.length ||
      (pending.current && (next !== "latest" || pending.current.direction === "latest"))
    )
      return
    const rows = el.querySelectorAll<HTMLElement>("[data-message-id]")
    const anchor = next === "before" ? rows[0] : rows[rows.length - 1]
    const request: Move = {
      direction: next,
      query,
      anchor,
      offset: anchor ? anchor.getBoundingClientRect().top - el.getBoundingClientRect().top : 0,
    }
    pending.current = request
    setLoading(next === "before")
    setError(false)
    direction.current = 0
    void move({ ...target, direction: next })
      .then((result) => {
        if (!result.ok) throw Error(result.error.message)
      })
      .catch(() => {
        if (pending.current !== request) return
        pending.current = null
        setLoading(false)
        if (next === "before") setError(true)
        else report(Error("消息暂时无法加载，请重试"))
      })
  }
  useLayoutEffect(() => {
    const el = area.current
    if (!page || !el) return
    const request = pending.current
    if (!initialized.current) {
      initialized.current = true
      if (query.mode === "locate")
        el.querySelector("[data-anchor]")?.scrollIntoView({ block: "center" })
      else el.scrollTop = query.mode === "after" ? 0 : el.scrollHeight
    } else if (request && request.query !== query) {
      pending.current = null
      setLoading(false)
      direction.current = 0
      // 在浏览器绘制前按同一条消息的实际位置补偿，不依赖气泡高度或消息序号连续。
      if (request.anchor?.isConnected) {
        el.scrollTop +=
          request.anchor.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          request.offset
      } else if (latest) {
        el.scrollTop = Math.max(0, el.scrollHeight - 2 * el.clientHeight)
      }
      if (latest) scrollToLatest(el)
    } else if (latest && atBottom.current && !request) {
      el.scrollTop = el.scrollHeight
    }
    measure(el)
  }, [area, query, page, latest])
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const resize = new ResizeObserver(() => measure(el))
    resize.observe(el)
    if (el.firstElementChild) resize.observe(el.firstElementChild)
    return () => {
      resize.disconnect()
      pending.current = null
    }
  }, [area])
  function bottom() {
    if (!latest || pending.current) shift("latest")
    else if (area.current) scrollToLatest(area.current)
  }
  return {
    loadingBefore,
    beforeMessagesError,
    showBackToLatest: away || !latest,
    hasMoreAfterMessages: !latest,
    onScrollToBottom: bottom,
    onViewportScroll(el: HTMLDivElement) {
      direction.current = el.scrollTop - lastScroll.current
      if (pending.current) pending.current.offset -= direction.current
      measure(el)
    },
    onReachTop() {
      if (page?.before && (direction.current < 0 || beforeMessagesError)) shift("before")
    },
    onReachBottom() {
      if (direction.current > 0 && !latest) shift(page?.after ? "after" : "latest")
    },
  }
}
