import { useEffect, useState } from "react"
import { useSdk } from "./context"
import type { Session } from "./runtime"

export function useAppPresence(id?: string, fallback?: boolean) {
  const sdk = useSdk()
  const [last, setLast] = useState<{
    session: Session
    id: string
    online: boolean | null
  }>()
  useEffect(() => {
    if (!sdk || !id) return
    return sdk.client.presence.watch("app", id, ({ online }) => {
      setLast({ session: sdk, id, online })
    })
  }, [sdk, id])
  if (!id) return undefined
  if (!sdk) return fallback
  return last?.session === sdk && last.id === id
    ? (last.online ?? undefined)
    : undefined
}
