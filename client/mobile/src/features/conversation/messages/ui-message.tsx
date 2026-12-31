import { useRef, useState, type ComponentProps, type ReactNode } from "react"
import { Alert, Image, Linking, Platform, Pressable, View, useWindowDimensions } from "react-native"
import { ScalableText as Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import type { ServerTarget } from "@/core/server-target"
import type { ResourceLoadState, ResolvedResource } from "@/core/resource-models"
import { readUIMessage, uiLinkTarget, uiLayout, uiChoicePalette, uiChoiceSurfaces, type UIMessage, type UIContent, type UIChoice, type UIChoiceColor, type UIChoiceView } from "@/core/ui-message"
import { MarkdownMessage } from "./markdown-message"

const accents = { green: "#166534", blue: "#1e40af", purple: "#6b21a8", amber: "#854d0e", neutral: "#374151" }

export function UIMessageCard({ body, messageId, currentUserId, server, resourceStates, onImagePress, onResourceError, onLongPress, canRespond = true, choice, onSubmitChoice }: {
  body: UIMessage & { summary?: string }
  conversationId?: string
  messageId?: string
  choice?: UIChoiceView
  onSubmitChoice?: (optionIds: string[]) => Promise<unknown>
  canRespond?: boolean
  currentUserId: string
  server: Pick<ServerTarget, "id" | "url">
  resourceStates: ReadonlyMap<string, ResourceLoadState>
  onImagePress: (fileId: string) => void
  onResourceError?: (fileId: string) => void
  onLongPress?: () => void
}) {
  const { colors, colorScheme } = useXGUITheme()
  const surfaces = uiChoiceSurfaces[colorScheme === "dark" ? "dark" : "light"]
  const dimensions = useWindowDimensions()
  const [cardWidth, setCardWidth] = useState(Math.min(420, dimensions.width))
  const { summary, ...raw } = body
  const valid = readUIMessage(raw)
  if (!valid) return <Text onLongPress={onLongPress} style={{ color: colors.textPrimary }}>{summary || "暂不支持查看该消息"}</Text>
  const accent = accents[valid.style?.accent ?? "green"]
  const padding = uiLayout.padding[valid.style?.density ?? "cozy"]
  function open(raw: string) {
    const target = uiLinkTarget(raw)
    if (!target) return
    const proceed = () => {
      if (Platform.OS === "web") { window.open(target.url, "_blank", "noopener,noreferrer"); return }
      void Linking.openURL(target.url).catch(() => Alert.alert("无法打开链接", "请稍后重试"))
    }
    if (Platform.OS === "web") { if (window.confirm(`打开外部链接\n${target.hostname}\n${target.url}`)) proceed(); return }
    Alert.alert(`打开外部链接：${target.hostname}`, target.url, [{ text: "取消", style: "cancel" }, { text: "打开浏览器", onPress: proceed }])
  }
  const render = (b: UIContent, key: number): ReactNode => {
    const textAlign = b.type === "image" || b.type === "choice" ? "left" : b.align ?? (b.type === "link" || b.type === "button" ? "center" : "left")
    switch (b.type) {
      case "text": return <Text key={key} selectable={!onLongPress} onLongPress={onLongPress} style={{ color: colors.textPrimary, fontSize: 15, lineHeight: 23, textAlign }}>{b.text}</Text>
      case "markdown": return <UIActionPressable key={key} accessible={false} onLongPress={onLongPress}><MarkdownMessage content={b.text} selectable={!onLongPress} currentUserId={currentUserId} serverUrl={server.url} onMentionPress={() => {}} resolveMentionLabel={() => undefined} ui={{ align: textAlign, onLink: open, onLongPress }} /></UIActionPressable>
      case "image": return <UIImage key={`${server.id}/${server.url}/${currentUserId}/${key}/${b.file_id}`} definition={b} state={resourceStates.get(b.file_id)} onImagePress={onImagePress} onResourceError={onResourceError} onLongPress={onLongPress} />
      case "link": case "button": {
        const iconId = b.type === "link" ? b.icon_file_id : undefined
        const icon = iconId ? resourceStates.get(iconId)?.resource?.uri : undefined
        return <UIActionPressable key={key} accessibilityRole="link" accessibilityLabel={b.title} onLongPress={onLongPress} onPress={() => open(b.url)} style={{ flexDirection: "row", alignItems: "center", justifyContent: textAlign === "left" ? "flex-start" : textAlign === "right" ? "flex-end" : "center", gap: 8, minHeight: 44, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: accent, borderRadius: 6, backgroundColor: b.type === "button" ? accent : undefined }}>
          {iconId ? <UIIcon uri={icon} color={colors.textPrimary} /> : null}
          <Text style={{ color: b.type === "button" ? "white" : colors.textPrimary, fontSize: 15, lineHeight: 23, textAlign, flexShrink: 1 }}>{b.title}</Text>
        </UIActionPressable>
      }
      case "choice": return <UIChoiceControl key={`${server.id}/${server.url}/${currentUserId}/${messageId}/${key}`} definition={b} view={choice} onSubmit={onSubmitChoice} messageId={messageId} accent={accent} accentName={valid.style?.accent ?? "green"} canRespond={canRespond} onLongPress={onLongPress} />
    }
  }
  return <UIActionPressable accessible={false} accessibilityLabel="应用消息" onLongPress={onLongPress} onLayout={(e) => setCardWidth(e.nativeEvent.layout.width)} style={{ width: 420, maxWidth: "100%", padding, gap: valid.style?.density === "compact" ? 10 : 14, backgroundColor: surfaces.card, borderRadius: 12, borderWidth: 1, borderColor: surfaces.cardBorder }}>
    {valid.blocks.map((b, i) => b.type === "row" ? <View key={i} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: b.align === "center" ? "center" : b.align === "right" ? "flex-end" : "flex-start" }}>{b.items.map((item, j) => <View key={j} style={{ minWidth: Math.min(112, Math.max(0, cardWidth - padding * 2)), maxWidth: "100%", flexShrink: 1 }}>{render(item, j)}</View>)}</View> : render(b, i))}
  </UIActionPressable>
}
// Disabling a card action must still allow the message menu on both platforms.
function UIActionPressable({ disabled, onPress, onLongPress, accessibilityState, ...props }: ComponentProps<typeof Pressable>) {
  const held = useRef(false)
  return <Pressable {...props} accessibilityState={{ ...accessibilityState, disabled: disabled ?? accessibilityState?.disabled }}
    onPressIn={() => { held.current = false }}
    onLongPress={onLongPress ? (event) => { event.stopPropagation(); held.current = true; onLongPress(event) } : undefined}
    onPress={onPress ? (event) => { if (!disabled && !held.current) onPress(event) } : undefined} />
}
function UIImage({ definition, state, onImagePress, onResourceError, onLongPress }: {
  definition: Extract<UIContent, { type: "image" }>
  state?: ResourceLoadState
  onImagePress: (fileId: string) => void
  onResourceError?: (fileId: string) => void
  onLongPress?: () => void
}) {
  const { colors } = useXGUITheme()
  const [failed, setFailed] = useState<ResolvedResource>()
  const retried = useRef(false)
  const resource = state?.resource
  const uri = resource && resource !== failed ? resource.uri : undefined
  return <UIActionPressable accessibilityRole="button" accessibilityLabel={`查看完整图片：${definition.alt}`} disabled={!uri} onLongPress={onLongPress} onPress={() => onImagePress(definition.file_id)} style={{ width: "100%", minHeight: 44, maxHeight: 360 }}>
    {uri ? <Image source={{ uri }} accessibilityLabel={definition.alt} resizeMode="contain" onError={() => {
      setFailed(resource ?? undefined)
      if (!retried.current && onResourceError) {
        retried.current = true
        onResourceError(definition.file_id)
      }
    }} style={{ width: "100%", aspectRatio: definition.width / definition.height, maxHeight: 360 }} /> : <Text style={{ color: colors.textSecondary, padding: 12 }}>{definition.alt}</Text>}
  </UIActionPressable>
}
function UIIcon({ uri, color }: { uri?: string; color: string }) {
  const [failed, setFailed] = useState(false)
  return uri && !failed ? <Image source={{ uri }} accessibilityIgnoresInvertColors onError={() => setFailed(true)} resizeMode="contain" style={{ width: 32, height: 32 }} /> : <Text accessibilityElementsHidden style={{ width: 32, height: 32, color, textAlign: "center", fontSize: 16 }}>↗</Text>
}
function UIChoiceControl({ definition, view = { answer: [], status: "unavailable" }, onSubmit, messageId, accent, accentName, canRespond, onLongPress }: { canRespond: boolean; definition: UIChoice; view?: UIChoiceView; onSubmit?: (optionIds: string[]) => Promise<unknown>; messageId?: string; accent: string; accentName: UIChoiceColor; onLongPress?: () => void }) {
  const { colors, colorScheme } = useXGUITheme()
  const surfaces = uiChoiceSurfaces[colorScheme === "dark" ? "dark" : "light"]
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState("")
  const [draft, setDraft] = useState<string[]>([])
  const single = definition.selection === "single"
  const immediate = single && definition.submit_mode === "immediate"
  const horizontal = definition.layout === "row"
  const selected = view.answer.length ? view.answer : view.pending ?? draft
  const locked = !canRespond || !onSubmit || !messageId || submitting || view.status !== "ready" || view.answer.length > 0
  const submit = (ids: string[]) => {
    if (inFlight.current || !onSubmit || !messageId || !canRespond || view.answer.length || !ids.length || (view.status !== "ready" && view.status !== "confirming")) return
    inFlight.current = true
    setDraft(ids)
    setSubmitting(true)
    setError("")
    void Promise.resolve().then(() => onSubmit(ids))
      .catch(() => setError("提交未完成，请按当前选择状态重试"))
      .finally(() => { inFlight.current = false; setSubmitting(false) })
  }
  const submitDisabled = !canRespond || submitting || !selected.length || (view.status !== "ready" && view.status !== "confirming")
  const status = view.answer.length ? "已提交选择" : submitting ? "提交中…" : view.status === "confirming" ? "正在确认" : view.status === "unavailable" ? "选择不可用" : view.status === "loading" ? "正在同步选择…" : ""
  return <View style={{ gap: 8, maxWidth: "100%" }}>
    <Text accessibilityRole="header" style={{ color: colors.textPrimary, fontSize: 15, lineHeight: 23, fontWeight: "600" }}>{definition.title}</Text>
    {immediate && !view.answer.length && <Text style={{ color: colors.textSecondary, fontSize: 12 }}>点击选项即提交</Text>}
    <View accessibilityRole={single && !immediate ? "radiogroup" : undefined} accessibilityLabel={definition.title} style={{ flexDirection: horizontal ? "row" : "column", flexWrap: "wrap", alignItems: "stretch", gap: 8, maxWidth: "100%" }}>
      {definition.options.map((o) => {
        const checked = selected.includes(o.id)
        const tone = uiChoicePalette(o.color ?? accentName, colorScheme === "dark")
        const emphasized = o.color !== undefined || checked
        const inactive = locked && !checked
        const mark = <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
          width: 16, height: 16, flexShrink: 0, borderWidth: 1,
          borderRadius: single ? 8 : 5, borderColor: checked || o.color ? tone.solid : colors.textSecondary,
          backgroundColor: checked ? tone.solid : surfaces.option,
          alignItems: "center", justifyContent: "center", opacity: single && !checked ? 0 : 1,
        }}>
          {checked && <View style={{ width: 5, height: 8, marginTop: -2, borderRightWidth: 2, borderBottomWidth: 2, borderColor: tone.onSolid, transform: [{ rotate: "45deg" }] }} />}
        </View>
        return <UIActionPressable key={o.id} accessibilityRole={immediate ? "button" : single ? "radio" : "checkbox"} accessibilityLabel={o.label} accessibilityState={{ ...(immediate ? { selected: checked } : { checked }), disabled: locked }} disabled={locked} onLongPress={onLongPress}
          onPress={() => {
            if (locked) return
            if (immediate) submit([o.id])
            else setDraft(single ? [o.id] : checked ? selected.filter((id) => id !== o.id) : [...selected, o.id])
          }}
          style={{ flexDirection: "row", gap: 8, alignItems: "center", justifyContent: single ? "center" : "flex-start", minHeight: 44, minWidth: 44, maxWidth: "100%", width: horizontal ? undefined : "100%", borderWidth: checked ? 2 : 1, borderColor: checked ? tone.solid : inactive ? surfaces.border : o.color ? tone.line : surfaces.border, borderRadius: 12, paddingHorizontal: checked ? 13 : 14, paddingVertical: checked ? 9 : 10, backgroundColor: checked ? tone.selected : inactive ? surfaces.disabled : o.color ? tone.soft : surfaces.option }}>
          {mark}
          <Text style={{ color: inactive ? surfaces.disabledText : emphasized ? tone.ink : surfaces.text, fontSize: 14, lineHeight: 22, fontWeight: o.color ? "500" : "400", flexShrink: 1, textAlign: single ? "center" : "left" }}>{o.label}</Text>
        </UIActionPressable>
      })}
    </View>
    {status ? <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary, fontSize: 14 }}>{status}</Text> : null}
    {error ? <Text accessibilityRole="alert" style={{ color: colors.textSecondary }}>{error}</Text> : null}
    {!view.answer.length && onSubmit && messageId && view.status !== "unavailable" && (!immediate || view.status === "confirming") ? <UIActionPressable accessibilityRole="button" accessibilityLabel={view.status === "confirming" ? "重试原选择" : "提交选择"} disabled={submitDisabled} onLongPress={onLongPress} onPress={() => submit(selected)} style={{ minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: submitDisabled ? surfaces.disabled : accent }}><Text style={{ color: submitDisabled ? surfaces.disabledText : "white", textAlign: "center", fontSize: 15 }}>{view.status === "confirming" ? "重试原选择" : "提交选择"}</Text></UIActionPressable> : null}
  </View>
}
