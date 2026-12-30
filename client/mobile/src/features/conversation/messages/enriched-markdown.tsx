import { useRouter } from "expo-router"
import { memo, useMemo } from "react"
import { Linking } from "react-native"
import { EnrichedMarkdownText, type MarkdownStyle } from "react-native-enriched-markdown"
import { mentionTokenPattern, parseMessageMentionTemplate } from "@/domain/messages/message-mentions"
import { buildUrlImagePreviewHref } from "@/navigation/image-preview"
import { useXGUITheme } from "@/xgui"
import type { MarkdownProps } from "./markdown-message"

const flags = { latexMath: true, superscript: true, subscript: true, highlight: true, admonitions: false }
const menu = {
  copy: { label: "复制" },
  copyAsMarkdown: { enabled: false },
  copyImageUrl: { enabled: false },
}
const labels = {
  list: { bulletPoint: "列表项", nestedBulletPoint: "子项", orderedItem: "第 {n} 项", nestedOrderedItem: "子项 {n}" },
  blockquote: { quote: "引用", nestedQuote: "嵌套引用" },
  math: { equation: "公式：{latex}" },
  table: { row: "第 {n} 行：{content}" },
}

const recognition = { text: mentionTokenPattern }

// 仅允许既有的链接协议。调试示例不传服务器地址，图片和外部链接均不生效。
function resolveUrl(value: string, serverUrl: string, image = false) {
  if (!serverUrl || !value?.trim()) return ""
  try {
    const url = new URL(value.trim(), serverUrl.replace(/\/+$/, "") + "/")
    const allowed = image ? ["http:", "https:"] : ["http:", "https:", "mailto:", "tel:"]
    return allowed.includes(url.protocol) ? url.toString() : ""
  } catch {
    return ""
  }
}

export default memo(function EnrichedMarkdown({
  content, currentUserId, resolveMentionLabel, onMentionPress, serverUrl, selectable = true, onMessageMenu,
}: MarkdownProps) {
  const { colors, colorScheme } = useXGUITheme()
  const router = useRouter()
  // 原生识别仅作用于普通文本，代码、链接目标和图片不做字符串替换。
  const mentions = useMemo(() => {
    if (!content.includes("{(@")) return undefined
    const variants: NonNullable<MarkdownStyle["linkVariants"]> = {}
    const targets = new Map<string, Parameters<MarkdownProps["onMentionPress"]>[0] | null>()
    for (const [token] of content.matchAll(mentionTokenPattern)) {
      if (targets.has(token)) continue
      const [part] = parseMessageMentionTemplate(token, resolveMentionLabel)
      if (part.type !== "mention") continue
      const target = part.targetType === "all" ? null : { id: part.id, type: part.targetType }
      targets.set(token, target)
      const highlighted = !target || (target.type === "user" && target.id === currentUserId.toLowerCase())
      variants["^" + token.replace(/[{}()]/g, "\\$&") + "$"] = {
        color: highlighted ? colors.orange : colors.link, underline: false,
        pill: { label: part.label, paddingHorizontal: 0, paddingVertical: 0 },
      }
    }
    return targets.size ? { variants, targets } : undefined
  }, [content, currentUserId, resolveMentionLabel, colors])
  const markdownStyle = useMemo<MarkdownStyle>(() => {
    const dark = colorScheme === "dark"
    const color = colors.textPrimary
    const paragraph = { fontSize: 15, fontWeight: "400", lineHeight: 23, color, marginTop: 0, marginBottom: 16 }
    const heading = (fontSize: number) => ({ ...paragraph, fontSize, lineHeight: Math.round(fontSize * 1.375), fontWeight: "600" })
    const code = {
      fontFamily: "JetBrainsMono", fontSize: 14, color, borderColor: "transparent",
      backgroundColor: dark ? "rgba(255,255,255,0.064)" : "rgba(0,0,0,0.072)",
    }
    return {
      paragraph,
      h1: heading(24), h2: heading(20), h3: heading(18), h4: heading(16), h5: heading(14), h6: heading(14),
      list: { ...paragraph, markerColor: color, bulletColor: color, itemSpacing: 4, gapWidth: 8 },
      taskList: { checkedColor: colors.brand, borderColor: colors.textSecondary, checkboxSize: 16 },
      blockquote: {
        ...paragraph, color: colors.textSecondary, borderColor: colors.separator,
        borderWidth: 2, gapWidth: 8, padding: 8, backgroundColor: colors.foreground5,
      },
      link: { color: colors.link, underline: false },
      linkVariants: mentions?.variants,
      image: { maxHeight: 320, resizeMode: "contain", borderRadius: 6, marginTop: 4, marginBottom: 4 },
      strikethrough: { color: colors.textSecondary },
      code: { ...code, marginHorizontal: 2, paddingHorizontal: 4 },
      codeBlock: {
        ...code, lineHeight: 21, padding: 12, borderWidth: 0, borderRadius: 6,
        syntaxColors: dark ? undefined : {
          keyword: "#A52564", string: "#075D49", number: "#105A9F", constant: "#105A9F", comment: "#69737E",
          function: "#6446A3", type: "#804108", tag: "#8B3D0D", attribute: "#075D49", property: "#105A9F",
        },
      },
      math: { color, fontSize: 16, padding: 4, marginTop: 0, marginBottom: 8, textAlign: "center", backgroundColor: "transparent" },
      inlineMath: { color },
      highlight: { color, backgroundColor: dark ? "#624E18" : "#FFEAA3" },
      thematicBreak: { marginTop: 20, marginBottom: 20 },
      table: {
        color, fontSize: 14, lineHeight: 20, headerTextColor: color,
        headerBackgroundColor: colors.foreground5, rowOddBackgroundColor: "transparent",
        rowEvenBackgroundColor: "transparent", borderColor: colors.separator, borderWidth: 0.5, borderRadius: 4,
        cellPaddingHorizontal: 8, cellPaddingVertical: 12,
      },
    }
  }, [colors, colorScheme, mentions])
  function openLink({ url }: { url: string }) {
    if (url.startsWith("{(@")) {
      const target = mentions?.targets.get(url)
      if (target) onMentionPress(target)
      return
    }
    const href = resolveUrl(url, serverUrl)
    if (href) void Linking.openURL(href).catch(() => {})
  }
  return (
    <EnrichedMarkdownText
      key={serverUrl}
      markdown={content}
      flavor="github"
      md4cFlags={flags}
      markdownStyle={markdownStyle}
      selectable={selectable}
      linkRecognition={mentions ? recognition : undefined}
      onLinkPress={openLink}
      onLinkLongPress={onMessageMenu}
      contextMenuItems={selectable && onMessageMenu ? [{ text: "消息操作", onPress: onMessageMenu }] : undefined}
      allowFontScaling={false}
      allowTrailingMargin={false}
      enableLinkPreview={false}
      enableTaskListItemToggle={false}
      enableCodeBlockWrapToggle={false}
      enableBlockContextMenu={false}
      resolveImageSource={({ url }) => ({ uri: resolveUrl(url, serverUrl, true) })}
      onImagePress={({ url }) => {
        const source = resolveUrl(url, serverUrl, true)
        if (source) router.push(buildUrlImagePreviewHref(source))
      }}
      selectionMenuConfig={menu}
      accessibilityLabels={labels}
      textBreakStrategy="highQuality"
    />
  )
})
