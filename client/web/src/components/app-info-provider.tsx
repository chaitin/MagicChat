import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"

import { defaultAppInfo, type AppInfo } from "@/lib/app-info"
import { webAuth } from "@/sdk/runtime"
import { AppInfoContext } from "@/lib/app-info-context"

export function AppInfoProvider({ children }: { children: ReactNode }) {
  const [appInfo, setAppInfo] = useState<AppInfo>(defaultAppInfo)
  const [authenticatedOverride, setAuthenticatedOverride] = useState<
    boolean | null
  >(null)

  const setAuthenticated = useCallback((authenticated: boolean) => {
    setAuthenticatedOverride(authenticated)
  }, [])

  useEffect(() => {
    let ignore = false

    async function loadAppInfo() {
      try {
        const auth = await webAuth()
        if (ignore) return
        const info = await auth.getInfo()

        if (!ignore) {
          setAppInfo({
            ...info,
            authenticated: info.authenticated === true,
            oidcProviders: info.thirdPartyProviders,
          })
        }
      } catch {
        // Keep the last known capabilities during a temporary network failure.
      }
    }

    void loadAppInfo()
    const timer = window.setInterval(loadAppInfo, 30_000)
    window.addEventListener("focus", loadAppInfo)

    return () => {
      ignore = true
      window.clearInterval(timer)
      window.removeEventListener("focus", loadAppInfo)
    }
  }, [])

  const value = useMemo(
    () => ({
      ...appInfo,
      authenticated: authenticatedOverride ?? appInfo.authenticated,
      setAuthenticated,
    }),
    [appInfo, authenticatedOverride, setAuthenticated]
  )

  return (
    <AppInfoContext.Provider value={value}>{children}</AppInfoContext.Provider>
  )
}
