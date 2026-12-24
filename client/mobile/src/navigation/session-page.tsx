import { uuid } from "expo-modules-core"
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter, type Href } from "expo-router"
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

type Kind = "image-preview" | "video-preview" | "send-to" | "chat-records"
type Snapshot = { content: ReactNode; onDismiss: () => void }

// 预览、转发与合并记录必须跟随源消息撤回或失权。路由只带本次打开的随机键，
// 不序列化消息、文件句柄或回调；换账号时整个作用域随导航树销毁。
function pageSource(kind: Kind) {
  let snapshot: Snapshot | null = null
  const listeners = new Set<() => void>()
  return {
    kind,
    id: uuid.v4(),
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    publish(next: Snapshot | null) {
      snapshot = next
      for (const listener of listeners) listener()
    },
  }
}
type Source = ReturnType<typeof pageSource>
const Pages = createContext<Map<string, Source> | null>(null)

export function SDKPageProvider({ children }: { children: ReactNode }) {
  const [pages] = useState(() => new Map<string, Source>())
  return <Pages.Provider value={pages}>{children}</Pages.Provider>
}

export function LivePage({
  kind,
  children,
  onDismiss,
}: {
  kind: Kind
  children: ReactNode
  onDismiss: () => void
}) {
  const pages = useContext(Pages)
  const router = useRouter()
  const [page] = useState(() => pageSource(kind))
  const pushed = useRef(false)
  useLayoutEffect(() => {
    if (!pages) return
    pages.set(page.id, page)
    return () => {
      pages.delete(page.id)
      page.publish(null)
    }
  }, [pages, page])
  useLayoutEffect(() => {
    page.publish({ content: children, onDismiss })
  }, [page, children, onDismiss])
  useEffect(() => {
    if (!pages || pushed.current) return
    pushed.current = true
    const pathname =
      kind === "chat-records"
        ? "/(app)/chat-records/[recordId]"
        : kind === "send-to"
          ? "/(app)/send-to"
          : "/" + kind
    const params = kind === "chat-records" ? { recordId: page.id } : { requestId: page.id }
    router.push({ pathname, params } as Href)
  }, [kind, page, pages, router])
  return null
}

const empty = () => null
const noop = () => () => {}
export function LivePageScreen({ kind }: { kind: Kind }) {
  const pages = useContext(Pages)
  const params = useLocalSearchParams<{ requestId?: string; recordId?: string }>()
  const id = kind === "chat-records" ? params.recordId : params.requestId
  const entry = typeof id === "string" ? pages?.get(id) : undefined
  const page = entry?.kind === kind ? entry : undefined
  const snapshot = useSyncExternalStore(page?.subscribe ?? noop, page?.read ?? empty, empty)
  const router = useRouter()
  const navigation = useNavigation()
  const focused = useIsFocused()
  const closing = useRef(false)
  useEffect(
    () =>
      navigation.addListener("beforeRemove", () => {
        closing.current = true
        page?.read()?.onDismiss()
      }),
    [navigation, page],
  )
  useEffect(() => {
    if (!snapshot && focused && !closing.current) {
      closing.current = true
      if (router.canGoBack()) router.back()
      else router.replace("/messages")
    }
  }, [snapshot, focused, router])
  return snapshot?.content ?? null
}
