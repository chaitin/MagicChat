import { createContext, useContext } from "react"
import type { Session } from "./runtime"
export const SdkContext = createContext<Session | null>(null)
export const useSdk = () => useContext(SdkContext)
