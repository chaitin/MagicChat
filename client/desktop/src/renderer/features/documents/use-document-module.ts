import { useEffect, useState } from "react"
export function useDocumentModule(targetId: string, initial: boolean) {
  const [state, setState] = useState({ targetId, enabled: initial })
  useEffect(() => {
    let disposed = false,
      loading = false
    const refresh = async () => {
      if (loading || !window.desktop || !targetId) return
      loading = true
      try {
        const result = await window.desktop.accountData.rtc({
          targetId,
          deviceId: "modules",
          path: "/rtc/modules",
          method: "GET",
        })
        if (!disposed && result.ok)
          setState({
            targetId,
            enabled: (result.data as { documentsEnabled: boolean }).documentsEnabled === true,
          })
      } catch {
      } finally {
        loading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener("focus", refresh)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
    }
  }, [targetId])
  return state.targetId === targetId ? state.enabled : initial
}
