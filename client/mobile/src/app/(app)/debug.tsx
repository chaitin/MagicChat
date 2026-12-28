import CodeSquareIcon from "@hugeicons/core-free-icons/dist/esm/CodeSquareIcon"
import PaintBoardIcon from "@hugeicons/core-free-icons/dist/esm/PaintBoardIcon"
import { DebugLink, DebugList } from "@/features/debug/debug-list"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function DebugRoute() {
  return (
    <DebugList title="调试" backTo="/me">
      <DebugLink title="主题配色" icon={PaintBoardIcon} color="brand" href="/debug/theme-colors" />
      <DebugLink title="Markdown 排版" icon={CodeSquareIcon} color="indigo" href="/debug/markdown-layout" separator />
    </DebugList>
  )
})
