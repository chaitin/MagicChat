import Attachment01Icon from "@hugeicons/core-free-icons/dist/esm/Attachment01Icon"
import CallIcon from "@hugeicons/core-free-icons/dist/esm/CallIcon"
import Camera01Icon from "@hugeicons/core-free-icons/dist/esm/Camera01Icon"
import ImagesIcon from "@hugeicons/core-free-icons/dist/esm/ImagesIcon"
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { preferenceStrings } from "@/adapters/sdk/preferences"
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
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets"
import { Text } from "@/components/mi-sans-text"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { addRecentEmoji, emojiItems, emojiLabels, normalizeRecentEmoji } from "@/features/conversation/composer/emoji-catalog"
import { useXGUITheme, useXGUIToast } from "@/xgui"
import { StickerPanel } from "@/features/conversation/stickers/sticker-panel"
import type { StickerPicker } from "@/features/conversation/stickers/sticker-resources"

export type ComposerAccessoryMode = "attachments" | "emoji" | null

const recentStorageKey = "jiying-mobile:expression-picker:recent"
const panelEnter = FadeInDown.duration(150)
  .easing(Easing.out(Easing.quad))
  .withInitialValues({ opacity: 0.65, transform: [{ translateY: 8 }] })
  .reduceMotion(ReduceMotion.System)
const dockTiming = {
  duration: 180,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
}
// 只有一段时间没有新的键盘帧，才由输入栏接管剩余的动画。
const keyboardStallMs = 100
const ios = Platform.OS === "ios"
let lastKeyboard = { width: 0, height: 0 }

function useAccessoryHeight(bottom: number, onKeyboardShow: () => void) {
  const { width, height } = useWindowDimensions()
  // 未收到过系统通知时保留原生动画高度作为后备，不能把它当成已收到隐藏通知。
  const [keyboard, setKeyboard] = useState(() => ({ ...lastKeyboard, visible: Keyboard.isVisible() ? true : null }))
  useEffect(() => {
    function onShow(keyboardHeight: number) {
      if (keyboardHeight > 0) lastKeyboard = { width, height: keyboardHeight }
      setKeyboard({ ...lastKeyboard, visible: keyboardHeight > 0 })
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
      setKeyboard({ ...lastKeyboard, visible: false })
    })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [width, onKeyboardShow])

  // Android 上报的高度已扣除导航栏；iOS 包含了外层已预留的底部安全区。
  const measured = keyboard.height - (ios ? bottom : 0)
  const valid = keyboard.width === width && measured > 0 && measured < height
  const panelHeight = valid ? measured : Math.min(300, Math.round(height * 0.36))
  return {
    panelHeight: ios && keyboard.visible ? 0 : panelHeight,
    keyboardHeight: keyboard.visible === null ? null : valid && keyboard.visible ? measured : 0,
  }
}

function AndroidComposerDock({ bottom, panelHeight, inputFocused, keyboardHeight, onKeyboardShow, children }: {
  bottom: number
  panelHeight: number
  inputFocused: boolean
  keyboardHeight: number | null
  onKeyboardShow: () => void
  children: ReactNode
}) {
  const { height, state } = useAnimatedKeyboard({
    isStatusBarTranslucentAndroid: true,
    isNavigationBarTranslucentAndroid: true,
  })
  const panel = useSharedValue(0)
  const ime = useSharedValue(0)
  // null 只跟随原生帧；0 表示正在收起；正数只用于本轮弹起丢帧后的校正。
  const target = useSharedValue<number | null>(null)
  const lastProgress = useSharedValue(0)
  const timer = useSharedValue<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    scheduleOnUI(() => {
      "worklet"
      const id = timer.get()
      if (id !== null) clearTimeout(id)
      timer.set(null)
    })
  }, [timer])
  useLayoutEffect(() => {
    // 从键盘切到面板时直接接住原高度，不要从零开始第二次上移。
    panel.set(Keyboard.isVisible() ? panelHeight : withTiming(panelHeight, dockTiming))
  }, [panel, panelHeight])
  useAnimatedReaction(
    () => state.get(),
    (next, previous) => {
      if (next === KeyboardState.OPEN && previous !== KeyboardState.OPEN) scheduleOnRN(onKeyboardShow)
    },
  )
  useAnimatedReaction(
    () => ({
      phase: state.get(),
      frame: Math.max(0, height.get() - bottom),
      focused: inputFocused,
      reported: keyboardHeight,
    }),
    ({ phase, frame, focused, reported }, previous) => {
      const phaseChanged = phase !== previous?.phase
      const notified = reported !== previous?.reported
      if (!phaseChanged && !notified && focused === previous?.focused && frame === previous.frame) return

      // 高度调整也可能触发 CLOSING；以失焦或本次隐藏通知确认收起，而不是沿用上次的 0。
      const refocused = focused && !previous?.focused
      const opening = phase === KeyboardState.OPENING
      const shown = notified && reported !== null && reported > 0
      if (!focused || (notified && reported === 0) || (phaseChanged && phase === KeyboardState.CLOSED && !shown)) target.set(0)
      else if (shown) target.set(reported)
      else if (refocused || (opening && phaseChanged && target.get() === 0)) target.set(null)

      const goal = target.get()
      // 重新聚焦时放行后续帧，但不要先跳到上次输入法残留的高度。
      const stale = refocused && !opening && !shown && frame === previous?.frame
      let next = stale ? ime.get() : frame
      if (phase === KeyboardState.CLOSED) next = 0
      else if (goal === 0) next = Math.min(ime.get(), next)
      ime.set(next)

      const id = timer.get()
      if (goal === null || next === goal || (goal > 0 && Math.abs(goal - next) <= 1)) {
        if (goal) target.set(null)
        if (id !== null) {
          clearTimeout(id)
          timer.set(null)
        }
        return
      }

      // UI 线程同时只保留一次检查。连续帧只更新进度时间，不逐帧创建动画。
      lastProgress.set(performance.now())
      if (id !== null) return
      function checkProgress() {
        const remaining = keyboardStallMs - (performance.now() - lastProgress.get())
        if (remaining > 0) {
          timer.set(setTimeout(checkProgress, remaining))
          return
        }
        timer.set(null)
        const end = target.get()
        if (end !== null) {
          ime.set(withTiming(end, dockTiming))
          if (end > 0) target.set(null)
        }
      }
      timer.set(setTimeout(checkProgress, keyboardStallMs))
    },
  )
  const dockStyle = useAnimatedStyle(() => ({ height: Math.max(ime.get(), panel.get()) }))
  return <Animated.View style={dockStyle}>{children}</Animated.View>
}

export function ComposerAccessoryPanel({
  disabled,
  inputFocused,
  stickerPicker,
  suspended,
  mode,
  onKeyboardShow,
  onCameraPress,
  onEmojiPress,
  onFilePress,
  onLibraryPress,
}: {
  disabled: boolean
  inputFocused: boolean
  stickerPicker?: StickerPicker
  suspended: boolean
  mode: ComposerAccessoryMode
  onKeyboardShow: () => void
  onCameraPress: () => void
  onEmojiPress: (emoji: string) => void
  onFilePress: () => void
  onLibraryPress: () => void
}) {
  const insets = useSafeAreaInsets()
  const { panelHeight, keyboardHeight } = useAccessoryHeight(insets.bottom, onKeyboardShow)
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const [recent, setRecent] = useState<string[]>([])
  const recentRef = useRef<string[]>([])
  const recentLoadRef = useRef<Promise<void>>(Promise.resolve())
  const recentWriteRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (mode !== "emoji") return
    let active = true
    recentLoadRef.current = preferenceStrings.getItem(recentStorageKey)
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
      .then(() => preferenceStrings.setItem(recentStorageKey, JSON.stringify(recentRef.current)))
      .catch(() => undefined)
    onEmojiPress(value)
  }

  const emoji = mode === "emoji" ? (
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
  ) : null
  const content = mode && panelHeight > 0 ? (
    <Animated.View
      key={mode}
      entering={panelEnter}
      style={{ backgroundColor: colors.background0, marginBottom: -insets.bottom, paddingBottom: insets.bottom }}
    >
      {mode === "emoji" && stickerPicker ? (
        <View style={{ height: panelHeight }}>
          <StickerPanel active={!suspended} disabled={disabled} picker={stickerPicker}>
            {emoji}
          </StickerPanel>
        </View>
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} style={{ height: panelHeight }}>
          {mode === "attachments" ? (
            <View style={styles.attachments}>
              <AccessoryAction disabled={disabled} icon={Camera01Icon} label="相机" onPress={onCameraPress} />
              <AccessoryAction disabled={disabled} icon={ImagesIcon} label="相册" onPress={onLibraryPress} />
              <AccessoryAction disabled={disabled} icon={Attachment01Icon} label="附件" onPress={onFilePress} />
              <AccessoryAction disabled={disabled} icon={Video01Icon} label="视频会议" onPress={showComingSoon} />
              <AccessoryAction disabled={disabled} icon={CallIcon} label="语音电话" onPress={showComingSoon} />
            </View>
          ) : emoji}
        </ScrollView>
      )}
    </Animated.View>
  ) : null

  if (ios || suspended) return content
  return (
    <AndroidComposerDock
      bottom={insets.bottom}
      inputFocused={inputFocused}
      keyboardHeight={keyboardHeight}
      panelHeight={mode ? panelHeight : 0}
      onKeyboardShow={onKeyboardShow}
    >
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
