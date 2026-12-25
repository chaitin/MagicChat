import Attachment01Icon from "@hugeicons/core-free-icons/dist/esm/Attachment01Icon"
import CallIcon from "@hugeicons/core-free-icons/dist/esm/CallIcon"
import Camera01Icon from "@hugeicons/core-free-icons/dist/esm/Camera01Icon"
import ImagesIcon from "@hugeicons/core-free-icons/dist/esm/ImagesIcon"
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native"
import Animated, {
  Easing,
  FadeInDown,
  KeyboardState,
  ReduceMotion,
  useAnimatedKeyboard,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"
import { Text } from "@/components/mi-sans-text"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { addRecentEmoji, emojiItems, emojiLabels, normalizeRecentEmoji } from "@/features/conversation/composer/emoji-catalog"
import { useXGUITheme, useXGUIToast } from "@/xgui"

export type ComposerAccessoryMode = "attachments" | "emoji" | null

const recentStorageKey = "jiying-mobile:expression-picker:recent"
const panelEnter = FadeInDown.duration(150)
  .easing(Easing.out(Easing.quad))
  .withInitialValues({ opacity: 0.65, transform: [{ translateY: 8 }] })
  .reduceMotion(ReduceMotion.System)
const ios = Platform.OS === "ios"
let lastKeyboard = { width: 0, height: 0 }

function useAccessoryHeight(bottom: number, onKeyboardShow: () => void) {
  const { width, height } = useWindowDimensions()
  const [keyboard, setKeyboard] = useState(() => ios && Keyboard.isVisible() ? null : lastKeyboard)
  useEffect(() => {
    function onShow(keyboardHeight: number) {
      if (keyboardHeight > 0) lastKeyboard = { width, height: keyboardHeight }
      // iOS 由外层避让键盘，Android 的面板要保留到键盘动画结束。
      setKeyboard(ios ? null : lastKeyboard)
    }
    const current = Keyboard.metrics()
    if (current) onShow(current.height)
    let visible = !!current
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (event) => {
      if (ios && !visible) onKeyboardShow()
      visible = true
      onShow(event.endCoordinates.height)
    })
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => {
      visible = false
      setKeyboard(lastKeyboard)
    })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [width, onKeyboardShow])

  if (!keyboard) return 0
  // Android 上报的高度已扣除导航栏；iOS 包含了外层已预留的底部安全区。
  const measured = keyboard.height - (ios ? bottom : 0)
  if (keyboard.width === width && measured > 0 && measured < height) return measured
  return Math.min(300, Math.round(height * 0.36))
}

function AndroidComposerDock({ bottom, panelHeight, onKeyboardShow, children }: {
  bottom: number
  panelHeight: number
  onKeyboardShow: () => void
  children: ReactNode
}) {
  const { height, state } = useAnimatedKeyboard({
    isStatusBarTranslucentAndroid: true,
    isNavigationBarTranslucentAndroid: true,
  })
  const panel = useSharedValue(0)
  useLayoutEffect(() => {
    // 从键盘切到面板时直接接住原高度，不要从零开始第二次上移。
    panel.set(Keyboard.isVisible() ? panelHeight : withTiming(panelHeight, {
      duration: 180,
      easing: Easing.out(Easing.cubic),
    }))
  }, [panel, panelHeight])
  useAnimatedReaction(
    () => state.value,
    (next, previous) => {
      if (next === KeyboardState.OPEN && previous !== KeyboardState.OPEN) scheduleOnRN(onKeyboardShow)
    },
  )
  // 原生逐帧高度包含导航栏。外层已留出安全区；两个面板与键盘只取较高的一份。
  const dockStyle = useAnimatedStyle(() => ({ height: Math.max(height.value - bottom, panel.value, 0) }))
  return <Animated.View style={dockStyle}>{children}</Animated.View>
}

export function ComposerAccessoryPanel({
  disabled,
  suspended,
  mode,
  onKeyboardShow,
  onCameraPress,
  onEmojiPress,
  onFilePress,
  onLibraryPress,
}: {
  disabled: boolean
  suspended: boolean
  mode: ComposerAccessoryMode
  onKeyboardShow: () => void
  onCameraPress: () => void
  onEmojiPress: (emoji: string) => void
  onFilePress: () => void
  onLibraryPress: () => void
}) {
  const insets = useSafeAreaInsets()
  const panelHeight = useAccessoryHeight(insets.bottom, onKeyboardShow)
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const [recent, setRecent] = useState<string[]>([])
  const recentRef = useRef<string[]>([])
  const recentLoadRef = useRef<Promise<void>>(Promise.resolve())
  const recentWriteRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (mode !== "emoji") return
    let active = true
    recentLoadRef.current = AsyncStorage.getItem(recentStorageKey)
      .then((saved) => {
        if (!saved) return
        const next = normalizeRecentEmoji([
          ...recentRef.current,
          ...normalizeRecentEmoji(JSON.parse(saved) as unknown),
        ])
        recentRef.current = next
        if (active) setRecent(next)
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [mode])

  function showComingSoon() {
    toast.show({ message: "敬请期待", type: "text", modal: false, duration: 1_000 })
  }

  function selectEmoji(value: string) {
    const next = addRecentEmoji(recentRef.current, value)
    recentRef.current = next
    setRecent(next)
    recentWriteRef.current = recentWriteRef.current
      .then(() => recentLoadRef.current)
      .then(() => AsyncStorage.setItem(recentStorageKey, JSON.stringify(recentRef.current)))
      .catch(() => undefined)
    onEmojiPress(value)
  }

  const content = mode && panelHeight > 0 ? (
    <Animated.View
      key={mode}
      entering={panelEnter}
      style={{ backgroundColor: colors.background0, marginBottom: -insets.bottom, paddingBottom: insets.bottom }}
    >
      <ScrollView showsVerticalScrollIndicator={false} style={{ height: panelHeight }}>
        {mode === "attachments" ? (
          <View style={styles.attachments}>
            <AccessoryAction disabled={disabled} icon={Camera01Icon} label="相机" onPress={onCameraPress} />
            <AccessoryAction disabled={disabled} icon={ImagesIcon} label="相册" onPress={onLibraryPress} />
            <AccessoryAction disabled={disabled} icon={Attachment01Icon} label="附件" onPress={onFilePress} />
            <AccessoryAction disabled={disabled} icon={Video01Icon} label="视频会议" onPress={showComingSoon} />
            <AccessoryAction disabled={disabled} icon={CallIcon} label="语音电话" onPress={showComingSoon} />
          </View>
        ) : (
          <>
            {recent.length > 0 ? (
              <EmojiSection disabled={disabled} label="最近使用" onSelect={selectEmoji} values={recent} />
            ) : null}
            <EmojiSection
              disabled={disabled}
              label="所有表情"
              onSelect={selectEmoji}
              values={emojiItems.map(([value]) => value)}
            />
          </>
        )}
      </ScrollView>
    </Animated.View>
  ) : null

  if (ios || suspended) return content
  return (
    <AndroidComposerDock bottom={insets.bottom} panelHeight={mode ? panelHeight : 0} onKeyboardShow={onKeyboardShow}>
      {content}
    </AndroidComposerDock>
  )
}

export function EmojiSection({
  disabled,
  label,
  onSelect,
  values,
}: {
  disabled: boolean
  label: string
  onSelect: (value: string) => void
  values: readonly string[]
}) {
  const { colors } = useXGUITheme()
  return (
    <View>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.textSecondary }]}>{label}</Text>
      <View style={styles.emojiGrid}>
        {values.map((value) => (
          <Pressable
            accessibilityLabel={emojiLabels.get(value) ?? value}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            key={value}
            onPress={() => onSelect(value)}
            pressRetentionOffset={0}
            style={({ pressed }) => [
              styles.emojiButton,
              pressed ? { backgroundColor: colors.background2 } : null,
            ]}
          >
            <Text style={styles.emojiText}>{value}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  )
}

function AccessoryAction({
  disabled,
  icon,
  label,
  onPress,
}: {
  disabled: boolean
  icon: IconData
  label: string
  onPress: () => void
}) {
  const { colors } = useXGUITheme()

  return (
    <View style={styles.action}>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        pressRetentionOffset={0}
        style={({ pressed }) => [
          styles.accessoryButton,
          { backgroundColor: pressed ? colors.background1 : colors.background2 },
        ]}
      >
        <AppIcon icon={icon} color={colors.textPrimary} size={iconSizes.accessory} />
      </Pressable>
      <Text style={[styles.actionLabel, { color: colors.textSecondary }]}>
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  attachments: { flexDirection: "row", flexWrap: "wrap", rowGap: 18, paddingHorizontal: 13, paddingVertical: 18 },
  emojiGrid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 13, paddingVertical: 4 },
  sectionTitle: { fontSize: 13, lineHeight: 20, paddingHorizontal: 13, paddingTop: 10 },
  action: { alignItems: "center", gap: 7, width: "25%" },
  actionLabel: { fontSize: 13, lineHeight: 20 },
  accessoryButton: {
    alignItems: "center",
    borderRadius: 10,
    height: 64,
    justifyContent: "center",
    width: 64,
  },
  emojiButton: {
    alignItems: "center",
    borderRadius: 6,
    height: 44,
    justifyContent: "center",
    width: "12.5%",
  },
  emojiText: {
    fontSize: 28,
    includeFontPadding: false,
    lineHeight: 36,
    textAlign: "center",
  },
})
