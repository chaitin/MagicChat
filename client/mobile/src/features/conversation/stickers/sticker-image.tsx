import { Image } from "expo-image"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AppState, Pressable, StyleSheet, View } from "react-native"
import type { HeldSticker, StickerVariant } from "@/adapters/sdk/contracts"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import { requestSticker, type StickerAPI } from "./sticker-resources"

function listenToApp(update: () => void) {
  const listener = AppState.addEventListener("change", update)
  return () => listener.remove()
}
const inForeground = () => AppState.currentState === "active"
export function useStickerForeground() {
  return useSyncExternalStore(listenToApp, inForeground, inForeground)
}

type Props = {
  api: Pick<StickerAPI, "acquireImage">
  id: string
  label: string
  variant: StickerVariant
  disabled?: boolean
  onSend?: () => void
  onLongPress?: () => void
  onPressOut?: () => void
}

// 只在可见时挂载。缩略图命中缓存原图时也不播放，原图预览另持一个句柄。
export function StickerImage({ api, id, label, variant, disabled, onSend, onLongPress, onPressOut }: Props) {
  const { colors } = useXGUITheme()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    api: Props["api"]; id: string; variant: StickerVariant; attempt: number
    image: HeldSticker | null; invalid: () => void
  }>()
  const longPress = useRef(false)
  useEffect(() => {
    const request = requestSticker(api, id, variant, (image) => {
      setResult({ api, id, variant, attempt, image, invalid: request.invalid })
    })
    return request.close
  }, [api, id, variant, attempt])
  const current = result?.api === api && result.id === id && result.variant === variant && result.attempt === attempt
    ? result : undefined
  const image = current?.image
  const failed = image === null
  const blocked = disabled || (!!onSend && image === undefined)
  return (
    <Pressable
      accessibilityRole={failed || onSend ? "button" : "image"}
      accessibilityLabel={failed ? "重新加载：" + label : onSend ? "发送表情：" + label : label}
      accessibilityState={{ busy: image === undefined, disabled: blocked }}
      disabled={blocked}
      onPressIn={() => { longPress.current = false }}
      onLongPress={onLongPress ? () => {
        longPress.current = true
        onLongPress()
      } : undefined}
      onPressOut={onPressOut ? () => { if (longPress.current) onPressOut() } : undefined}
      onPress={() => {
        if (blocked || longPress.current) return
        if (failed) setAttempt((n) => n + 1)
        else if (image) onSend?.()
      }}
      style={({ pressed }) => [styles.container, disabled && { opacity: 0.5 }, pressed && onSend ? { backgroundColor: colors.foreground5 } : null]}
    >
      {image ? (
        <Image
          key={attempt}
          source={{ uri: image.localUri }}
          recyclingKey={image.localUri}
          cachePolicy="none"
          contentFit="contain"
          autoplay={variant === "original"}
          useAppleWebpCodec={false}
          onError={current.invalid}
          style={StyleSheet.absoluteFill}
        />
      ) : failed ? (
        <Text style={{ color: colors.textSecondary, fontSize: 13 }}>重试</Text>
      ) : (
        <View style={[styles.placeholder, { backgroundColor: colors.foreground5 }]} />
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 8 },
  placeholder: { width: "76%", height: "76%", borderRadius: 8 },
})
