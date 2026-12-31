import { Component, lazy, memo, Suspense, type ComponentProps } from "react"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import { MarkdownFallback } from "./markdown-fallback"

export type MarkdownProps = ComponentProps<typeof MarkdownFallback> & {
  onMessageMenu?: () => void
}

const NativeMarkdown = lazy(() => import("./enriched-markdown"))

// 普通 Markdown 优先使用原生组件，加载或渲染失败时保留可读内容。
class MarkdownBoundary extends Component<MarkdownProps> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }

  render() {
    return this.state.failed ? <MarkdownFallback {...this.props} /> : <NativeMarkdown {...this.props} />
  }
}

export const MarkdownMessage = memo(function MarkdownMessage(props: MarkdownProps) {
  const { colors } = useXGUITheme()
  // 原生 MD4C 没有暴露关闭隐式链接的配置。UI 使用共享解析器，
  // 保持文本和可执行链接与经过校验的消息契约一致。
  if (props.ui) return <MarkdownFallback {...props} />
  return (
    <Suspense fallback={<Text selectable={props.selectable} style={{ color: colors.textPrimary }}>{props.content}</Text>}>
      <MarkdownBoundary key={props.serverUrl} {...props} />
    </Suspense>
  )
})
