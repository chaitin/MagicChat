import { type ReactNode } from "react"
import { RTCProvider } from "./rtc-provider"
import { useIntegrations } from "@/lib/integration-context"
export function WebRTC({ children }: { children: ReactNode }) {
  const sdk = useIntegrations()
  return <RTCProvider sdk={sdk}>{children}</RTCProvider>
}
