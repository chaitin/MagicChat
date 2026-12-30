import { useEffect, type ReactNode } from "react"
import { useSdk } from "@/sdk/context"
import { IntegrationContext } from "@/lib/integration-context"
export function IntegrationProvider({ children }: { children: ReactNode }) {
  const sdk = useSdk()
  useEffect(() => {
    if (!sdk) return
    void sdk.client.modules.watch().catch(() => {})
    const update = () => {
      void sdk.client.modules
        .setForeground(document.visibilityState === "visible")
        .catch(() => {})
    }
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [sdk])
  return (
    <IntegrationContext.Provider value={sdk?.client ?? null}>
      {children}
    </IntegrationContext.Provider>
  )
}
