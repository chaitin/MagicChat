import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ChatTarget, DraftProjection } from "../../../shared/sdk-compose"
import type {
  ReadBridge,
  ReadMessage,
  ReadPage,
  ReadQuery,
  ReadResults,
  ReadRoom,
  ReadScope,
  ReadUpdate,
} from "../../../shared/sdk-chat"

type Range =
  | { mode: "latest" }
  | { mode: "before" | "after"; seq: number }
  | { mode: "locate"; messageId: string }
type View = {
  query: ReadQuery
  target: ChatTarget
  quote?: Pick<ReadMessage, "id" | "author" | "text">
  draft?: DraftProjection
  memberRevision?: number
  status?: import("../../../shared/sdk-tools").LiveStatus
  page?: ReadPage
  error?: string
}
const empty: ReadResults = { hits: [], nextCursor: null }
export function useSdkReader(bridge: ReadBridge, targetId: string, chatVisible = true) {
  const scope = useRef<ReadScope | null>(null)
  const [rooms, setRooms] = useState<ReadRoom[]>()
  const [draftPreviews, setDraftPreviews] = useState<ReadonlyMap<string, string>>(new Map())
  const [error, setError] = useState("")
  const [reload, setReload] = useState(0)
  const [link, setLink] = useState("")
  const [queueError, setQueueError] = useState<Extract<ReadUpdate, { type: "queueError" }>>()
  const [view, setView] = useState<View>()
  const [term, setTerm] = useState("")
  const [revision, setRevision] = useState(0)
  const [results, setResults] = useState<ReadResults>(empty)
  const [searchError, setSearchError] = useState("")
  const [searching, setSearching] = useState(false)
  const [cursors, setCursors] = useState<string[]>([])
  const keyword = term.trim()
  const cursor = cursors.at(-1) ?? null
  const target = view?.target
  useLayoutEffect(() => {
    if (chatVisible || !target) return
    setView(undefined)
    void bridge.deselect(target).catch(() => {})
  }, [bridge, chatVisible, target])
  useEffect(() => {
    const binding = { targetId, viewId: crypto.randomUUID() }
    scope.current = binding
    setDraftPreviews(new Map())
    setQueueError(undefined)
    const stop = bridge.onChanged((event) => {
      if (
        scope.current !== binding ||
        event.viewId !== binding.viewId ||
        event.targetId !== targetId
      )
        return
      switch (event.type) {
        case "draftPreviews":
          setDraftPreviews(new Map(event.items))
          break
        case "rooms":
          setError("")
          setRooms(event.rooms)
          setView((previous) =>
            previous && event.rooms.some((r) => r.id === previous.query.conversationId)
              ? previous
              : undefined,
          )
          break
        case "error":
          if (event.requestId)
            setView((previous) =>
              previous?.query.requestId === event.requestId
                ? { ...previous!, page: undefined, error: event.message }
                : previous,
            )
          else setError(event.message)
          break
        case "connection":
          setLink(event.state)
          break
        case "queueError":
          setQueueError(event)
          break
        case "invalidated":
          setView((previous) => {
            if (!previous || previous.query.conversationId !== event.conversationId) return previous
            if (event.lostAccess) return undefined
            return previous.quote ? { ...previous, quote: undefined } : previous
          })
          setResults(empty)
          setCursors([])
          setRevision((v) => v + 1)
          break
        case "membersChanged":
          setView((previous) =>
            previous &&
            previous.query.requestId === event.requestId &&
            previous.query.conversationId === event.conversationId
              ? { ...previous, memberRevision: (previous.memberRevision ?? 0) + 1 }
              : previous,
          )
          break
        case "live":
          setView((previous) =>
            previous &&
            previous.target.requestId === event.requestId &&
            previous.target.conversationId === event.conversationId
              ? { ...previous, status: { ...previous.status, ...event.status } }
              : previous,
          )
          break
        case "outbox":
          setView((previous) =>
            previous?.page &&
            previous.query.mode === "latest" &&
            previous.query.requestId === event.requestId &&
            previous.query.conversationId === event.conversationId
              ? { ...previous, page: { ...previous.page, outbox: event.rows } }
              : previous,
          )
          break
        case "draft":
          setView((previous) =>
            previous &&
            previous.query.requestId === event.requestId &&
            previous.query.conversationId === event.conversationId
              ? {
                  ...previous,
                  draft: event.draft,
                  quote:
                    previous.quote?.id === event.draft.content.replyTarget?.id
                      ? previous.quote
                      : undefined,
                }
              : previous,
          )
          break
        case "page":
          setView((previous) =>
            previous &&
            previous.query.requestId === event.requestId &&
            previous.query.conversationId === event.conversationId
              ? {
                  ...previous,
                  query: event.range ?? previous.query,
                  page: event.page,
                  error: undefined,
                }
              : previous,
          )
      }
    })
    void bridge
      .start(binding)
      .then((result) => {
        if (scope.current === binding && !result.ok) setError(result.error.message)
      })
      .catch(() => {
        if (scope.current === binding) setError("无法连接账号服务")
      })
    return () => {
      scope.current = null
      stop()
      void bridge.stop(binding).catch(() => {})
    }
  }, [targetId, bridge, reload])
  const select = useCallback(
    (conversationId: string, range: Range = { mode: "latest" }) => {
      const binding = scope.current
      if (!binding) return
      const query: ReadQuery = { ...range, conversationId, requestId: crypto.randomUUID() }
      const target = { ...binding, requestId: query.requestId, conversationId }
      setView((previous) => {
        // 同一会话翻页时只带当前引用的展示摘要，草稿仍只保存 ID。
        if (previous?.query.conversationId !== conversationId) return { query, target }
        const quoteId = previous.draft?.content.replyTarget?.id
        if (!quoteId) return { query, target }
        const row = previous.page?.messages.find((m) => m.id === quoteId)
        if (!row)
          return {
            query,
            target,
            quote: previous.quote?.id === quoteId ? previous.quote : undefined,
          }
        if (row.kind === "revoked") return { query, target }
        return { query, target, quote: { id: row.id, author: row.author, text: row.text } }
      })
      function failed(message: string) {
        if (scope.current === binding)
          setView((previous) =>
            previous?.query.requestId === query.requestId
              ? { query, target, error: message }
              : previous,
          )
      }
      void bridge
        .select({ ...binding, ...query })
        .then((result) => {
          if (!result.ok) failed(result.error.message)
        })
        .catch(() => failed("读取消息失败"))
    },
    [bridge],
  )
  useEffect(() => {
    const binding = scope.current
    if (!binding || !keyword || !rooms) return
    let live = true
    setSearching(true)
    setSearchError("")
    const timer = setTimeout(() => {
      void bridge
        .search({ ...binding, keyword, cursor })
        .then((result) => {
          if (!live || binding !== scope.current) return
          if (result.ok) setResults(result.data)
          else if (result.error.code !== "cancelled") setSearchError(result.error.message)
        })
        .catch(() => {
          if (live) setSearchError("搜索失败，请重试")
        })
        .finally(() => {
          if (live) setSearching(false)
        })
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [bridge, keyword, cursor, revision, rooms, reload])
  function clearSearchPage() {
    setResults(empty)
    setSearchError("")
  }
  return {
    scope: scope.current,
    rooms,
    draftPreviews,
    error,
    link,
    queueError,
    queueResumed: () => setQueueError((current) => (current === queueError ? undefined : current)),
    view,
    select,
    move: bridge.move,
    term,
    results,
    searchError,
    searching,
    search(value: string) {
      setTerm(value)
      setCursors([])
      clearSearchPage()
    },
    hasPrevious: cursors.length > 0,
    previous() {
      setCursors((list) => list.slice(0, -1))
      clearSearchPage()
    },
    next() {
      const next = results.nextCursor
      if (next) {
        setCursors((list) => [...list, next])
        clearSearchPage()
      }
    },
    retry() {
      setRooms(undefined)
      setView(undefined)
      setError("")
      clearSearchPage()
      setReload((n) => n + 1)
    },
  }
}
