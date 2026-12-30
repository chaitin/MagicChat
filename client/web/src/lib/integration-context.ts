import { createContext, useContext } from "react"
import type { IntegrationClient } from "../../../integrations/typescript/integrations"
export const IntegrationContext = createContext<IntegrationClient | null>(null)
export function useIntegrations() {
  return useContext(IntegrationContext)
}
