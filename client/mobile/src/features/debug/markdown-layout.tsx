import { useRouter, type Href } from "expo-router"
import { memo, useCallback, useState } from "react"
import { FlatList, Pressable, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Text } from "@/components/mi-sans-text"
import { AppHeader } from "@/components/navigation/app-header"
import { MarkdownMessage } from "@/features/conversation/messages/markdown-message"
import { useXGUITheme } from "@/xgui"
import { markdownExamples } from "./markdown-examples"

type Example = typeof markdownExamples[number]
const modes = [{ title: "渲染", source: false }, { title: "原文", source: true }]
const keepPosition = { minIndexForVisible: 0 }

export function MarkdownLayout() {
  const router = useRouter()
  const { bottom } = useSafeAreaInsets()
  const { colors } = useXGUITheme()
  // 状态按示例保存，滚出可见区、卡片被回收后仍能恢复。
  const [sources, setSources] = useState<Record<string, boolean>>({})
  const setSource = useCallback((id: string, source: boolean) => {
    setSources(previous => ({ ...previous, [id]: source }))
  }, [])

  return (
    <View style={{ flex: 1, backgroundColor: colors.background0 }}>
      <AppHeader title="Markdown 排版" onBackPress={() => router.canGoBack() ? router.back() : router.replace("/debug" as Href)} />
      <FlatList
        data={markdownExamples}
        extraData={sources}
        keyExtractor={item => item.id}
        contentContainerStyle={{ paddingTop: 8, paddingHorizontal: 16, paddingBottom: bottom + 12 }}
        maintainVisibleContentPosition={keepPosition}
        initialNumToRender={5}
        windowSize={5}
        renderItem={({ item }) => (
          <ExampleCard item={item} source={sources[item.id] ?? false} onChange={setSource} />
        )}
      />
    </View>
  )
}

const ExampleCard = memo(function ExampleCard({ item, source, onChange }: {
  item: Example
  source: boolean
  onChange: (id: string, source: boolean) => void
}) {
  const { colors } = useXGUITheme()
  return (
    <View style={[styles.card, { backgroundColor: colors.background2 }]}>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>{item.title}</Text>
        <View style={styles.modes}>
          <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.foreground5 }]} />
          {modes.map(mode => {
            const selected = source === mode.source
            return (
              <Pressable
                key={mode.title}
                accessibilityRole="tab"
                accessibilityLabel={item.title + "，" + mode.title}
                accessibilityState={{ selected }}
                onPress={() => onChange(item.id, mode.source)}
                style={styles.tab}
              >
                {({ pressed }) => (
                  <Text style={[styles.label, {
                    color: selected ? colors.textPrimary : colors.textSecondary,
                    backgroundColor: selected ? colors.background5 : "transparent",
                    fontWeight: selected ? "600" : "400",
                    opacity: pressed ? 0.6 : 1,
                  }]}>{mode.title}</Text>
                )}
              </Pressable>
            )
          })}
        </View>
      </View>
      <View style={[styles.body, { borderTopColor: colors.separator }]}>
        {source ? <Source content={item.content} /> : <Preview content={item.content} />}
      </View>
    </View>
  )
})

function Source({ content }: { content: string }) {
  const { colors } = useXGUITheme()
  return <Text selectable style={[styles.source, { color: colors.textPrimary }]}>{content}</Text>
}

const noMention = () => undefined

function Preview({ content }: { content: string }) {
  return (
    <MarkdownMessage
      content={content}
      selectable
      currentUserId=""
      serverUrl=""
      onMentionPress={noMention}
      resolveMentionLabel={noMention}
    />
  )
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, marginBottom: 12, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16 },
  heading: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  title: { flex: 1, fontSize: 15, fontWeight: "600", lineHeight: 22 },
  modes: { flexDirection: "row", paddingHorizontal: 2 },
  track: { position: "absolute", top: 7, bottom: 7, left: 0, right: 0, borderRadius: 9 },
  tab: { minWidth: 50, minHeight: 48, justifyContent: "center", paddingHorizontal: 1 },
  label: { textAlign: "center", fontSize: 13, lineHeight: 20, paddingVertical: 4, borderRadius: 7, overflow: "hidden" },
  body: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  source: { fontFamily: "JetBrainsMono", fontSize: 14, lineHeight: 22 },
})
