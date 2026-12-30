import Cancel01Icon from "@hugeicons/core-free-icons/dist/esm/Cancel01Icon"
import Download01Icon from "@hugeicons/core-free-icons/dist/esm/Download01Icon"
import PauseIcon from "@hugeicons/core-free-icons/dist/esm/PauseIcon"
import PlayIcon from "@hugeicons/core-free-icons/dist/esm/PlayIcon"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { XGUILoadingIcon } from "@/xgui/components/xgui-loading-icon"
import { useXGUITheme } from "@/xgui/theme/use-xgui-theme"

export type XGUIPreviewBarProps = {
  children?: ReactNode
  onClose: () => void
  onSave?: () => void
  saving?: boolean
  video?: {
    playing: boolean
    loading?: boolean
    onCanvasPress?: () => void
    onToggle?: () => void
    progress?: ReactNode
  }
}

export function XGUIPreviewBar({ children, onClose, onSave, saving, video }: XGUIPreviewBarProps) {
  const insets = useSafeAreaInsets()
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      {video?.onCanvasPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={video.onToggle ? "隐藏中央播放控件" : "显示中央播放控件"}
          onPress={video.onCanvasPress}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {video && (video.onToggle || video.loading) ? (
        <View pointerEvents="box-none" style={styles.playback}>
          <PreviewButton
            central
            label={video.loading ? "正在准备播放" : video.playing ? "暂停视频" : "播放视频"}
            icon={video.playing ? PauseIcon : PlayIcon}
            onPress={video.onToggle}
            busy={video.loading}
          />
        </View>
      ) : null}
      {video?.progress}
      <View pointerEvents="box-none" style={[styles.bar, {
        paddingBottom: Math.max(insets.bottom, 10),
        paddingHorizontal: Math.max(insets.left, insets.right, 16),
      }]}>
        <PreviewButton
          label={video ? "保存视频到相册" : "保存图片到相册"}
          icon={Download01Icon}
          onPress={onSave}
          busy={saving}
        />
        <View pointerEvents="none" style={styles.center}>{children}</View>
        <PreviewButton label={video ? "关闭视频预览" : "关闭图片预览"} icon={Cancel01Icon} onPress={onClose} />
      </View>
    </View>
  )
}

function PreviewButton({ label, icon, onPress, busy = false, central = false }: {
  label: string
  icon: IconData
  onPress?: () => void
  busy?: boolean
  central?: boolean
}) {
  const { colors } = useXGUITheme()
  const color = colors.background2
  const disabled = busy || !onPress
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, central && styles.playButton]}
    >
      {({ pressed }) => {
        const opacity = pressed ? 0.4 : 0.2
        return (
          <>
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: colors.background4, opacity }]}
            />
            {busy ? <XGUILoadingIcon color={color} size={22} /> : (
              <AppIcon
                icon={icon}
                color={color}
                fill={central ? color : undefined}
                size={central ? iconSizes.accessory : iconSizes.navigation}
                strokeWidth={1.5}
              />
            )}
          </>
        )
      }}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
  playback: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  playButton: { width: 64, height: 64, borderRadius: 32 },
  bar: {
    alignItems: "center",
    flexDirection: "row",
    paddingTop: 10,
  },
  center: { flex: 1, alignItems: "center" },
  button: {
    alignItems: "center",
    borderRadius: 22,
    height: 44,
    justifyContent: "center",
    overflow: "hidden",
    width: 44,
  },
})
