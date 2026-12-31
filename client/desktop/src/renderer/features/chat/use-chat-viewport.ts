import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { ReadBridge, ReadMove, ReadPage, ReadQuery } from "../../../shared/sdk-chat"
import type { ChatTarget } from "../../../shared/sdk-compose"

type Direction = ReadMove["direction"]
type Move = { direction: Direction; query: ReadQuery; anchor?: HTMLElement; offset: number }

export function focusVisibleMessage(area: Element | null, messageId: string) {
  const node = Array.from(area?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(
    (item) => item.dataset.messageId === messageId,
  )
  if (!node) return false
  node.scrollIntoView({ block: "center" })
  node.animate([{ backgroundColor: "var(--muted)" }, { backgroundColor: "transparent" }], {
    duration: 900,
  })
  return true
}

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
    // 缩放和分数像素布局可能让视觉贴底时仍有几像素的测量尾差。
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4
    // 贴底时由 ResizeObserver 跟随，避免浏览器锚定产生的滚动被误判为上翻。
    el.style.overflowAnchor = latest && atBottom.current && !pending.current ? "none" : "auto"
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
    const rows = el.querySelectorAll<HTMLElement>(
      "[data-message-id]:not([data-delivery],[data-virtual])",
    )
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
      const anchor = el.querySelector("[data-anchor]")
      if (anchor) anchor.scrollIntoView({ block: "center" })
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
  const onResize = useEffectEvent((el: HTMLDivElement) => {
    // 按布局变化前的位置决定是否跟随，避免把草稿恢复或气泡换行误判为用户上翻。
    if (initialized.current && latest && atBottom.current && !pending.current) {
      el.scrollTop = el.scrollHeight
    }
    measure(el)
  })
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const resize = new ResizeObserver(() => onResize(el))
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
    // 定位和翻页窗口也可能已经覆盖最后一条消息，不能用订阅模式代替分页结果。
    showBackToLatest: away,
    hasMoreAfterMessages: !latest && !!page?.after,
    onScrollToBottom: bottom,
    onViewportScroll(el: HTMLDivElement) {
      direction.current = el.scrollTop - lastScroll.current
      // 代码滚动已同步测量。迟到的同位置事件不能抢在尺寸回调前取消贴底。
      if (direction.current === 0) return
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
