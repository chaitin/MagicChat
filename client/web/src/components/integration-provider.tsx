import { useEffect, useState, type ReactNode } from "react"
import { useSdk } from "@/sdk/context"
import { IntegrationContext } from "@/lib/integration-context"
import { createWebIntegrations } from "@/lib/integration-sdk"
import type { IntegrationClient } from "../../../integrations/typescript/integrations"
export function IntegrationProvider({ children }: { children: ReactNode }) {
 const sdk = useSdk()
 const [entry, setEntry] = useState<{ owner: typeof sdk; client: IntegrationClient } | null>(null)
 useEffect(() => {
  if (!sdk) return
  let closed = false
  const pending = createWebIntegrations(sdk.identity.userId)
  const update = () => { void pending.then(client => client.modules.setForeground(document.visibilityState === 'visible')).catch(() => {}) }
  const stop = sdk.client.subscribe(event => {
   if ((event.name === 'application.event' && event.data.event.startsWith('rtc.')) || (event.name === 'connection.changed' && event.data === 'ready'))
    void pending.then(client => client.meetings.invalidate()).catch(() => {})
  })
  void pending.then(async client => {
   if (closed) { await client.close(); return }
   setEntry({ owner: sdk, client })
   await client.modules.watch()
   update()
  }).catch(() => {})
  document.addEventListener('visibilitychange', update)
  return () => { closed = true; stop(); document.removeEventListener('visibilitychange', update); void pending.then(client => client.close()).catch(() => {}) }
 }, [sdk])
 return <IntegrationContext.Provider value={entry?.owner === sdk ? entry.client : null}>{children}</IntegrationContext.Provider>
}
