import FavouriteIcon from "@hugeicons/core-free-icons/dist/esm/FavouriteIcon"
import SmileIcon from "@hugeicons/core-free-icons/dist/esm/SmileIcon"
import StickerIcon from "@hugeicons/core-free-icons/dist/esm/StickerIcon"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { AppState, FlatList, Pressable, ScrollView, StyleSheet, View } from "react-native"
import type { Sticker } from "@/adapters/sdk/contracts"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes, iconStroke } from "@/components/icons/icon-metrics"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme, XGUILoadingIcon } from "@/xgui"
import { XGUIOverlay } from "@/xgui/components/xgui-overlay-host"
import { StickerImage, useStickerForeground } from "./sticker-image"
import { watchStickerCatalog, type Catalog, type StickerPicker } from "./sticker-resources"

const tabs = [
  { key: "emoji", label: "静态表情", icon: SmileIcon },
  { key: "builtin", label: "动图表情", icon: StickerIcon },
  { key: "personal", label: "我的收藏", icon: FavouriteIcon },
] as const
type Tab = typeof tabs[number]["key"]

export function StickerPanel({ picker, disabled, active, children }: {
  picker: StickerPicker
  disabled: boolean
  active: boolean
  children: ReactNode
}) {
  const { colors } = useXGUITheme()
  const foreground = useStickerForeground()
  const [tab, setTab] = useState<Tab>("emoji")
  const [snapshot, setSnapshot] = useState<{ owner: StickerPicker["api"]; state: Catalog }>()
  const reader = useRef<ReturnType<typeof watchStickerCatalog> | null>(null)
  const { api } = picker
  const visible = active && foreground
  useEffect(() => {
    if (!visible) return
    const catalog = watchStickerCatalog(api, (state) => {
      setSnapshot((old) => ({
        owner: api,
        state: !state.list && old?.owner === api ? { ...state, list: old.state.list } : state,
      }))
    })
    reader.current = catalog
    return () => {
      reader.current = null
      catalog.close()
    }
  }, [api, visible])
  const state = snapshot?.owner === api ? snapshot.state : undefined
  const items = tab === "builtin" ? state?.list?.builtinItems : state?.list?.items
  return (
    <>
      <View style={[styles.tabs, { borderBottomColor: colors.separator }]}>
        {tabs.map(({ label, key, icon }) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: tab === key }}
            onPress={() => setTab(key)}
            style={styles.tab}
          >
            <AppIcon
              icon={icon}
              color={tab === key ? colors.brand : colors.textSecondary}
              size={iconSizes.list}
              strokeWidth={tab === key ? iconStroke.activeTab : iconStroke.normal}
            />
          </Pressable>
        ))}
      </View>
      {tab === "emoji" ? (
        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      ) : !visible ? null : items?.length ? (
        <StickerGrid key={tab} items={items} picker={picker} disabled={disabled} />
      ) : (
        <View style={styles.empty}>
          {state?.list?.initialized ? (
            <Text style={{ color: colors.textSecondary, fontSize: 14 }}>
              {tab === "personal" ? "长按聊天中的表情，可添加到我的收藏" : "暂无动图表情"}
            </Text>
          ) : state?.error && !state.busy ? (
            <Pressable accessibilityRole="button" onPress={() => void reader.current?.refresh()} style={styles.retry}>
              <Text style={{ color: colors.link, fontSize: 14 }}>加载失败，点击重试</Text>
            </Pressable>
          ) : (
            <XGUILoadingIcon size={22} color={colors.textSecondary} />
          )}
        </View>
      )}
    </>
  )
}

const stickerColumns = 6
const viewabilityConfig = { itemVisiblePercentThreshold: 1 }

function StickerGrid({ items, picker, disabled }: {
  items: Sticker[]
  picker: StickerPicker
  disabled: boolean
}) {
  const { colors } = useXGUITheme()
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const [preview, setPreview] = useState<Sticker>()
  const live = useRef<StickerPicker | null>(null)
  useLayoutEffect(() => {
    live.current = disabled ? null : picker
    return () => { live.current = null }
  }, [picker, disabled])
  const active = () => live.current?.api === picker.api && AppState.currentState === "active"

  return (
    <>
      <FlatList
        data={items}
        numColumns={stickerColumns}
        initialNumToRender={4}
        windowSize={3}
        keyExtractor={(item) => item.id}
        style={{ flex: 1 }}
        contentContainerStyle={styles.grid}
        keyboardShouldPersistTaps="handled"
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={({ viewableItems }) => setVisible(new Set(viewableItems.map(({ item }) => item.id)))}
        onScrollBeginDrag={() => setPreview(undefined)}
        renderItem={({ item }) => (
          <View style={styles.cell}>
            {visible.has(item.id) ? (
              <StickerImage
                key={item.thumbnailUrl ?? item.url}
                api={picker.api}
                id={item.id}
                label={item.name}
                variant="thumbnail"
                disabled={disabled}
                onSend={() => { if (active()) void live.current?.send(item.id) }}
                onLongPress={() => setPreview(item)}
                onPressOut={() => setPreview(current => current?.id === item.id ? undefined : current)}
              />
            ) : null}
          </View>
        )}
      />
      {preview && visible.has(preview.id) ? (
        <XGUIOverlay>
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.empty]}>
            <View style={[styles.preview, { backgroundColor: colors.background2, borderColor: colors.separator }]}>
              <StickerImage api={picker.api} id={preview.id} label={preview.name} variant="original" />
              <Text numberOfLines={1} style={{ textAlign: "center", color: colors.textPrimary, fontSize: 14 }}>
                {preview.name}
              </Text>
            </View>
          </View>
        </XGUIOverlay>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { alignItems: "center", justifyContent: "center", width: 52, height: 48 },
  empty: { alignItems: "center", justifyContent: "center", flex: 1 },
  retry: { justifyContent: "center", minHeight: 48, paddingHorizontal: 12 },
  grid: { paddingHorizontal: 8, paddingVertical: 6 },
  cell: { width: `${100 / stickerColumns}%`, aspectRatio: 1, padding: 3 },
  preview: { width: 164, height: 188, padding: 12, gap: 8, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
})
