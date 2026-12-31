import { DocumentLoadingState } from "@/components/documents/document-loading-state"
import * as React from "react"
import { useBlocker, type BlockerFunction } from "react-router"
import { Button } from "@/components/ui/button"
import { magicDocRequest } from "@/lib/magicdoc-api"

type Session = {
  document_id: string
  url: string
  remote_key: string
  remote_auth: boolean
}
type Props = {
  documentId: string
  onLeaveGuardChange?: (guard: (() => boolean) | null) => void
}
const confirmLeave = () =>
  window.confirm("离开前请确认文档中显示已保存或已同步，确定离开吗？")

function ExternalDocumentHistoryGuard({ active }: { active: boolean }) {
  const activeRef = React.useRef(active)
  React.useLayoutEffect(() => {
    activeRef.current = active
  }, [active])
  // Explicit workspace links already consult onLeaveGuardChange. POP changes
  // (Back/Forward) bypass those handlers and do not fire beforeunload.
  const shouldBlock = React.useCallback<BlockerFunction>(
    ({ historyAction, currentLocation, nextLocation }) =>
      activeRef.current &&
      historyAction === "POP" &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search) &&
      !confirmLeave(),
    []
  )
  const blocker = useBlocker(shouldBlock)
  React.useEffect(() => {
    if (blocker.state === "blocked") blocker.reset()
  }, [blocker])
  return null
}
export function ExternalDocumentSession(props: Props) {
  return <ExternalDocument key={props.documentId} {...props} />
}
function ExternalDocument(props: Props) {
  const { documentId, onLeaveGuardChange } = props
  const [session, setSession] = React.useState<Session | null>(null)
  const [error, setError] = React.useState("")
  const [attempt, setAttempt] = React.useState(0)
  const frame = React.useRef<HTMLIFrameElement>(null)
  React.useEffect(() => {
    if (!session) return
    // The current standalone studio exposes no cross-origin dirty-state bridge.
    // Ask the user to confirm its visible save state instead of claiming that
    // the outer application can acknowledge the provider's durable writes.
    onLeaveGuardChange?.(confirmLeave)
    const host = window as Window & {
      documentHost?: { setDirty: (value: boolean) => void }
      ReactNativeWebView?: { postMessage: (value: string) => void }
    }
    const setDirty = (dirty: boolean) => {
      host.documentHost?.setDirty(dirty)
      host.ReactNativeWebView?.postMessage(
        JSON.stringify({ type: "document-dirty", dirty })
      )
    }
    const setExportContext = (active: boolean) => {
      host.ReactNativeWebView?.postMessage(
        JSON.stringify({
          type: "document-download-context",
          documentId,
          pageUrl: window.location.href,
          documentType: !active
            ? null
            : session.remote_key.startsWith("md:")
              ? "markdown"
              : session.remote_key.startsWith("rich:")
                ? "document"
                : null,
        })
      )
    }
    setExportContext(true)
    const editorOrigin = new URL(session.url).origin
    const acknowledgeExport = (event: Event) => {
      const data = (event as CustomEvent).detail
      if (
        !(
          session.remote_key.startsWith("rich:") ||
          session.remote_key.startsWith("md:")
        ) ||
        data?.documentId !== documentId
      )
        return
      frame.current?.contentWindow?.postMessage(
        {
          type: "magicchat-file-export-ack",
          id: data.id,
          index: data.index,
          ok: data.ok,
        },
        editorOrigin
      )
    }
    window.addEventListener(
      "magicchat-native-file-export-ack",
      acknowledgeExport
    )
    const receiveExport = (event: MessageEvent) => {
      if (
        !host.ReactNativeWebView ||
        !(
          session.remote_key.startsWith("rich:") ||
          session.remote_key.startsWith("md:")
        ) ||
        event.origin !== editorOrigin ||
        event.source !== frame.current?.contentWindow
      )
        return
      const data = event.data
      if (data?.type === "magicchat-file-export-ready") {
        frame.current?.contentWindow?.postMessage(
          { type: "magicchat-file-export-config" },
          editorOrigin
        )
      } else if (data?.type === "magicchat-file-export") {
        try {
          const payload = JSON.stringify({
            ...data,
            type: "document-file-export",
            documentId,
            documentType: session.remote_key.startsWith("md:")
              ? "markdown"
              : "document",
            pageUrl: window.location.href,
          })
          if (payload.length <= 70000)
            host.ReactNativeWebView.postMessage(payload)
        } catch {
          /* Malformed provider messages have no native capability. */
        }
      }
    }
    window.addEventListener("message", receiveExport)
    setDirty(true)
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", unload)
    return () => {
      onLeaveGuardChange?.(null)
      setExportContext(false)
      window.removeEventListener("message", receiveExport)
      window.removeEventListener(
        "magicchat-native-file-export-ack",
        acknowledgeExport
      )
      setDirty(false)
      window.removeEventListener("beforeunload", unload)
    }
  }, [documentId, session, onLeaveGuardChange])
  React.useEffect(() => {
    const controller = new AbortController()
    void magicDocRequest<Session>(
      documentId,
      "external-session",
      controller.signal,
      {}
    )
      .then((value) => {
        if (controller.signal.aborted) return
        const url = new URL(value.url)
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.pathname !== "/studio/"
        )
          throw new Error("文档服务地址无效")
        if (location.protocol === "https:" && url.protocol !== "https:")
          throw new Error("请为独立文档服务配置 HTTPS 访问入口")
        setSession(value)
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "文档打开失败")
      })
    return () => controller.abort()
  }, [documentId, attempt])

  function reconnect() {
    setSession(null)
    setError("")
    setAttempt((value) => value + 1)
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <ExternalDocumentHistoryGuard active={!!session} />
      {error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5">
          <p role="alert">{error}</p>
          <Button onClick={reconnect}>重试</Button>
        </div>
      ) : session ? (
        <iframe
          ref={frame}
          key={`${session.url}:${attempt}`}
          title="MagicDoc 文档编辑器"
          className="min-h-0 w-full flex-1 border-0"
          src={session.url}
          allow="clipboard-read; clipboard-write; fullscreen"
          allowFullScreen
          referrerPolicy="no-referrer"
          onLoad={() =>
            frame.current?.contentWindow?.postMessage(
              { type: "magicchat-file-export-config" },
              new URL(session.url).origin
            )
          }
        />
      ) : (
        <DocumentLoadingState
          label="正在打开文档"
          description="正在连接 MagicDoc，请稍候"
        />
      )}
    </section>
  )
}
