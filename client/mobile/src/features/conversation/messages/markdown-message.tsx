import { Component, lazy, memo, Suspense, type ComponentProps } from "react"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import { MarkdownFallback } from "./markdown-fallback"

export type MarkdownProps = ComponentProps<typeof MarkdownFallback> & {
  onMessageMenu?: () => void
}

const NativeMarkdown = lazy(() => import("./enriched-markdown"))

// 只在原生模块无法加载或某一段渲染出错时降级，不按语法或消息来源切换实现。
class MarkdownBoundary extends Component<MarkdownProps> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }

  render() {
    return this.state.failed ? <MarkdownFallback {...this.props} /> : <NativeMarkdown {...this.props} />
  }
}

export const MarkdownMessage = memo(function MarkdownMessage(props: MarkdownProps) {
  const { colors } = useXGUITheme()
  return (
    <Suspense fallback={<Text selectable={props.selectable} style={{ color: colors.textPrimary }}>{props.content}</Text>}>
      <MarkdownBoundary key={props.serverUrl} {...props} />
    </Suspense>
  )
})
