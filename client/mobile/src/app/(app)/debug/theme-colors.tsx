import Moon02Icon from "@hugeicons/core-free-icons/dist/esm/Moon02Icon"
import Sun03Icon from "@hugeicons/core-free-icons/dist/esm/Sun03Icon"
import { DebugLink, DebugList } from "@/features/debug/debug-list"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function ThemeColorsRoute() {
  return (
    <DebugList title="主题配色" backTo="/debug">
      <DebugLink title="明亮" icon={Sun03Icon} color="orange" href="/debug/theme-colors/light" />
      <DebugLink title="黑暗" icon={Moon02Icon} color="indigo" href="/debug/theme-colors/dark" separator />
    </DebugList>
  )
})
