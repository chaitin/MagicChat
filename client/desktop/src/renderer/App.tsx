import { useCallback, useEffect, useState } from "react"
import { AnimatedToastProvider } from "@/components/motion/animated-toast-provider"
import { WindowTitleBar } from "@/components/window-title-bar"
import { LoginPage } from "@/features/auth/login-page"
import { useNotificationPermission } from "./notification-permission-provider"
import { UpdateProvider } from "./update-provider"
import type { ThemePreference } from "../shared/desktop"

export type Theme = ThemePreference

type ResolvedTheme = Exclude<Theme, "system">

export function App() {
  const { ensureNotificationPermission } = useNotificationPermission()
  const [theme, setTheme] = useState<Theme>("system")
  const [organizationName, setOrganizationName] = useState("")
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  )

  useEffect(() => {
    let cancelled = false
    void window.desktop?.getAppSettings().then((result) => {
      if (!cancelled && result.ok) {
        setTheme(result.data.theme)
        if (!window.desktop?.auth?.accounts && result.data.notifications.desktopEnabled) {
          void ensureNotificationPermission({ remindOnce: true })
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [ensureNotificationPermission])

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const update = () => setSystemTheme(media.matches ? "dark" : "light")
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])

  function changeTheme(nextTheme: Theme) {
    const previousTheme = theme
    setTheme(nextTheme)
    const persistence = window.desktop?.setTheme(nextTheme)
    if (!persistence) return
    void persistence
      .then((result) => {
        if (!result.ok) setTheme((current) => (current === nextTheme ? previousTheme : current))
      })
      .catch(() => {
        setTheme((current) => (current === nextTheme ? previousTheme : current))
      })
  }

  const resolvedTheme = theme === "system" ? systemTheme : theme
  const windowTitle = organizationName ? `即应 Chat · ${organizationName}` : "即应 Chat"
  const changeOrganizationName = useCallback((name: string) => setOrganizationName(name), [])

  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark")
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    document.title = windowTitle
  }, [windowTitle])

  useEffect(() => {
    let audio: HTMLAudioElement | null = null
    return window.desktop?.onPlayMessageSound(() => {
      audio ??= new Audio(
        new URL("./assets/sounds/message-notification.ogg", document.baseURI).href,
      )
      audio.currentTime = 0
      void audio.play().catch(() => undefined)
    })
  }, [])

  return (
    <AnimatedToastProvider>
      <UpdateProvider>
        <div className="flex h-dvh flex-col overflow-hidden">
          <WindowTitleBar
            brandTitle={
              window.desktop?.auth?.accounts && !window.desktop.sdkPrimary
                ? "即应 · SDK 候选版"
                : "即应 Chat"
            }
            organizationName={organizationName}
          />
          <div className="min-h-0 flex-1">
            <div className="app-shell">
              <LoginPage
                theme={theme}
                resolvedTheme={resolvedTheme}
                onThemeChange={changeTheme}
                onOrganizationNameChange={changeOrganizationName}
              />
            </div>
          </div>
        </div>
      </UpdateProvider>
    </AnimatedToastProvider>
  )
}
