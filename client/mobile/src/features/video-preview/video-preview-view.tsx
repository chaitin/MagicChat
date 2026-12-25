import Cancel01Icon from "@hugeicons/core-free-icons/dist/esm/Cancel01Icon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { useEvent } from "expo"
import { NavigationBar } from "expo-navigation-bar"
import { StatusBar } from "expo-status-bar"
import { useVideoPlayer, VideoView } from "expo-video"
import { useEffect, useRef } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { type ResolvedResource, type ResourceDownloadProgress } from "@/core/resource-models"
import { formatFileSize } from "@/domain/messages/message-presenter"
import { XGUIButton, XGUILoadingIcon, XGUIProgress } from "@/xgui"

export type DownloadState =
  | { status: "preparing" }
  | { status: "downloading"; progress: ResourceDownloadProgress }
  | { status: "ready"; resource: ResolvedResource }
  | { status: "error"; message: string }
  | { status: "cancelled" }

export function VideoPreviewView({state, active, canRetry, retry, close, playbackAttempt, retryPlayback, top}: {
  state: DownloadState
  active: boolean
  canRetry: boolean
  retry: () => void
  close: () => void
  playbackAttempt: number
  retryPlayback: () => void
  top: number
}) {
  const progress = state.status === "downloading" ? state.progress : null
  const percent = progress?.totalBytes
    ? Math.min(100, Math.max(0, Math.floor(progress.bytesWritten / progress.totalBytes * 100)))
    : null

  return (
    <View style={styles.screen}>
      <StatusBar hidden />
      <NavigationBar hidden={false} style="dark" />
      {state.status === "ready" ? (
        <DownloadedVideo
          key={playbackAttempt}
          active={active}
          resource={state.resource}
          onRetry={retryPlayback}
        />
      ) : (
        <View style={styles.feedback}>
          {state.status === "preparing" || (state.status === "downloading" && percent === null) ? (
            <XGUILoadingIcon color="#fff" size={32} />
          ) : null}
          <Text style={styles.text}>
            {state.status === "preparing" ? "正在准备下载"
              : state.status === "downloading" ? "正在下载视频"
              : state.status === "cancelled" ? "下载已中断"
              : state.message}
          </Text>
          {progress ? (
            <View style={styles.progress}>
              {percent !== null ? <XGUIProgress accessibilityLabel="视频下载进度" value={percent} /> : null}
              <Text style={styles.detail}>
                {percent !== null ? `${percent}% · ` : ""}{formatFileSize(progress.bytesWritten)}
                {progress.totalBytes ? ` / ${formatFileSize(progress.totalBytes)}` : ""}
              </Text>
            </View>
          ) : null}
          {canRetry && (state.status === "error" || state.status === "cancelled") ? (
            <XGUIButton onPress={retry} size="mini">重新下载</XGUIButton>
          ) : null}
        </View>
      )}
      <Pressable
        accessibilityLabel="关闭视频预览"
        accessibilityRole="button"
        hitSlop={8}
        onPress={close}
        style={[styles.close, { top: Math.max(top, 12) }]}
      >
        <AppIcon icon={Cancel01Icon} color="#fff" size={iconSizes.navigation} />
      </Pressable>
    </View>
  )
}

export function DownloadedVideo({ active, resource, onRetry }: {
  active: boolean
  resource: ResolvedResource
  onRetry: () => void
}) {
  const player = useVideoPlayer(resource.uri, (instance) => {
    instance.staysActiveInBackground = false
    instance.showNowPlayingNotification = false
  })
  const { status } = useEvent(player, "statusChange", { status: player.status })
  const autoPlayedRef = useRef(false)
  useEffect(() => {
    if (active && status === "readyToPlay" && !autoPlayedRef.current) {
      autoPlayedRef.current = true
      player.play()
    }
  }, [active, player, status])
  useEffect(() => {
    if (!active) player.pause()
    return () => {
      // The hook may already have released the native player during unmount.
      try { player.pause() } catch {}
    }
  }, [active, player])

  if (status === "error") return (
    <View style={styles.feedback}>
      <Text style={styles.text}>视频已下载，但无法播放，可能是视频编码不受支持</Text>
      <XGUIButton onPress={onRetry} size="mini">重试播放</XGUIButton>
    </View>
  )

  return (
    <View style={styles.screen}>
      {/* TextureView follows the page fade; SurfaceView is composited separately. */}
      <VideoView
        buttonOptions={{ showSettings: false }}
        contentFit="contain"
        fullscreenOptions={{ enable: false }}
        nativeControls
        player={player}
        style={styles.screen}
        surfaceType="textureView"
      />
      {status === "loading" ? (
        <View pointerEvents="none" style={styles.preparing}>
          <XGUILoadingIcon color="#fff" size={32} />
          <Text style={styles.text}>正在准备播放</Text>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { backgroundColor: "#000", flex: 1 },
  feedback: { alignItems: "center", flex: 1, gap: 18, justifyContent: "center", paddingHorizontal: 32 },
  text: { color: "#fff", fontSize: 15, lineHeight: 23, textAlign: "center" },
  detail: { color: "#ccc", fontSize: 13, marginTop: 12, textAlign: "center" },
  progress: { maxWidth: 320, width: "100%" },
  close: { alignItems: "center", backgroundColor: "rgba(0,0,0,0.4)", borderRadius: 22, height: 44, justifyContent: "center", left: 12, position: "absolute", width: 44, zIndex: 1 },
  preparing: { ...StyleSheet.absoluteFill, alignItems: "center", gap: 16, justifyContent: "center" },
})
