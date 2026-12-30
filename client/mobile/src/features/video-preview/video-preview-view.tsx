import { useEvent, useEventListener } from "expo"
import { NavigationBar } from "expo-navigation-bar"
import { StatusBar } from "expo-status-bar"
import { useVideoPlayer, type VideoPlayer, VideoView } from "expo-video"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { type ResolvedResource, type ResourceDownloadProgress } from "@/core/resource-models"
import { formatFileSize } from "@/domain/messages/message-presenter"
import { XGUIButton, XGUILoadingIcon, XGUIPreviewBar, XGUIProgress } from "@/xgui"

export type DownloadState =
  | { status: "preparing" }
  | { status: "downloading"; progress: ResourceDownloadProgress }
  | { status: "ready"; resource: ResolvedResource }
  | { status: "error"; message: string }
  | { status: "cancelled" }

type PreviewActions = {
  active: boolean
  close: () => void
  onSave?: () => void
  saving: boolean
}

export function VideoPreviewView({ state, canRetry, retry, playbackAttempt, retryPlayback, ...actions }: PreviewActions & {
  state: DownloadState
  canRetry: boolean
  retry: () => void
  playbackAttempt: number
  retryPlayback: () => void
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
          {...actions}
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
      {state.status !== "ready" ? (
        <XGUIPreviewBar onClose={actions.close} video={{ playing: false }} />
      ) : null}
    </View>
  )
}

function seekVideo(player: VideoPlayer, fraction: number, ended: boolean) {
  // Android 播到结尾后仍可能保留自动播放意图，往回拖时先保持暂停。
  if (ended || fraction === 1) player.pause()
  player.currentTime = player.duration * fraction
}

export function DownloadedVideo({ active, close, onSave, saving, resource, onRetry }: PreviewActions & {
  resource: ResolvedResource
  onRetry: () => void
}) {
  const player = useVideoPlayer(resource.uri, (instance) => {
    instance.staysActiveInBackground = false
    instance.showNowPlayingNotification = false
    instance.timeUpdateEventInterval = 0.2
  })
  const { status } = useEvent(player, "statusChange", { status: player.status })
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing })
  const [ended, setEnded] = useState(false)
  const [showPlaybackButton, setShowPlaybackButton] = useState(true)
  useEventListener(player, "playToEnd", () => setEnded(true))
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

  const canControl = active && (status === "readyToPlay" || (ended && status === "idle"))
  function seek(fraction: number) {
    seekVideo(player, fraction, ended)
    setEnded(fraction === 1)
  }

  function togglePlayback() {
    if (ended) {
      setEnded(false)
      player.replay()
    } else if (isPlaying) player.pause()
    else player.play()
  }

  return (
    <>
      {status === "error" ? (
        <View style={styles.feedback}>
          <Text style={styles.text}>视频已下载，但无法播放，可能是视频编码不受支持</Text>
          <XGUIButton onPress={onRetry} size="mini">重试播放</XGUIButton>
        </View>
      ) : (
        // Android 播放器会自行分发触摸。用原生保留的外层 View 隔离它，点击交给上方的控件层。
        <View collapsable={false} pointerEvents="none" style={styles.screen}>
          {/* TextureView 随页面一起淡出，避免独立渲染层遮挡页面切换。 */}
          <VideoView
            allowsVideoFrameAnalysis={false}
            contentFit="contain"
            fullscreenOptions={{ enable: false }}
            nativeControls={false}
            player={player}
            style={styles.screen}
            surfaceType="textureView"
          />
        </View>
      )}
      <XGUIPreviewBar
        onClose={close}
        onSave={onSave}
        saving={saving}
        video={{
          playing: isPlaying && !ended,
          loading: status === "loading",
          onCanvasPress: canControl ? () => setShowPlaybackButton((visible) => !visible) : undefined,
          onToggle: canControl && showPlaybackButton ? togglePlayback : undefined,
          progress: <PlaybackProgress player={player} ended={ended} onSeek={canControl ? seek : undefined} />,
        }}
      />
    </>
  )
}

// 只更新独立的进度条，不让时间事件反复渲染播放器和操作按钮。
function PlaybackProgress({ player, ended, onSeek }: {
  player: VideoPlayer
  ended: boolean
  onSeek?: (fraction: number) => void
}) {
  const [width, setWidth] = useState(0)
  const [time, setTime] = useState(0)
  const [preview, setPreview] = useState<number | null>(null)
  const finger = useRef<string | null>(null)
  const duration = player.duration
  const canSeek = !!onSeek && Number.isFinite(duration) && duration > 0 && width > 0
  if (!canSeek && preview !== null) setPreview(null)
  const position = preview ?? (ended ? 1 : duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0)
  const at = (x: number) => Math.min(1, Math.max(0, x / width))

  useEventListener(player, "timeUpdate", ({ currentTime }) => {
    if (Number.isFinite(currentTime)) setTime(currentTime)
  })
  function cancel() {
    finger.current = null
    setPreview(null)
  }
  useLayoutEffect(() => {
    if (!canSeek) finger.current = null
  }, [canSeek])

  function commit(fraction: number) {
    if (!canSeek || !Number.isFinite(fraction)) return
    setTime(duration * fraction)
    onSeek(fraction)
  }

  return (
    <View
      accessible
      accessibilityLabel="视频播放进度"
      accessibilityRole="adjustable"
      accessibilityState={{ disabled: !canSeek }}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(position * 100) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "increment") commit(Math.min(1, position + 0.05))
        if (nativeEvent.actionName === "decrement") commit(Math.max(0, position - 0.05))
      }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      hitSlop={{ top: 16, bottom: 8 }}
      onStartShouldSetResponder={() => canSeek}
      onResponderGrant={({ nativeEvent: touch }) => {
        if (!canSeek || touch.touches.length !== 1) return
        finger.current = touch.identifier
        setPreview(at(touch.locationX))
      }}
      onResponderStart={({ nativeEvent }) => {
        if (nativeEvent.touches.length > 1) cancel()
      }}
      onResponderMove={({ nativeEvent: touch }) => {
        if (finger.current === touch.identifier) setPreview(at(touch.locationX))
      }}
      onResponderRelease={({ nativeEvent: touch }) => {
        // 拖动只预览位置，松手才让原生播放器定位一次。
        if (finger.current === touch.identifier) commit(at(touch.locationX))
        cancel()
      }}
      onResponderTerminate={cancel}
      onTouchCancel={cancel}
      style={styles.scrubber}
    >
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <XGUIProgress value={position * 100} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { backgroundColor: "#000", flex: 1 },
  feedback: { alignItems: "center", flex: 1, gap: 18, justifyContent: "center", paddingHorizontal: 32 },
  text: { color: "#fff", fontSize: 15, lineHeight: 23, textAlign: "center" },
  detail: { color: "#ccc", fontSize: 13, marginTop: 12, textAlign: "center" },
  progress: { maxWidth: 320, width: "100%" },
  scrubber: { height: 20, justifyContent: "center" },
})
