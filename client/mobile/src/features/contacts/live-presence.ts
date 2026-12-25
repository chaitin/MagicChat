import { createContext, useContext, useEffect, useState } from "react"

type Watch = (
  kind: "user" | "app",
  id: string,
  receive: (state: { online: boolean | null }) => void,
  fail: () => void,
) => () => void
export const PresenceWatch = createContext<Watch | null>(null)

// 只为正在挂载的行订阅。未获取状态时不显示离线标记。
export function useLivePresence(kind: "user" | "app" | "group" | null, id: string) {
  const watch = useContext(PresenceWatch)
  const [status, setStatus] = useState<{ kind: string; id: string; online: boolean | null }>()
  useEffect(() => {
    if (!watch || !kind || kind === "group") return
    let live = true
    const receive = ({ online }: { online: boolean | null }) => {
      if (live) setStatus({ kind, id, online })
    }
    const stop = watch(kind, id, receive, () => receive({ online: null }))
    return () => {
      live = false
      stop()
    }
  }, [watch, kind, id])
  return status?.kind === kind && status.id === id ? (status.online ?? undefined) : undefined
}
