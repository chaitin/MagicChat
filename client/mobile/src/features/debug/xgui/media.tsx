import { useEffect, useState } from "react"
import { Image, Pressable, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { XGUIButton, XGUIGallery, XGUIPreviewBar, XGUIProgress, useXGUITheme } from "@/xgui"
import { Example, Note, Row } from "./examples"

const images = [
  { label: "应用图标", asset: require("../../../../assets/images/icon.png") },
  { label: "启动标志", asset: require("../../../../assets/images/splash-logo-dark.png") },
]

export function GalleryDemo() {
  const { colors } = useXGUITheme()
  const [index, setIndex] = useState<number | null>(null)
  const [saved, setSaved] = useState<number[]>([])
  const [failed, setFailed] = useState(false)
  function show(next: number | null) {
    setFailed(false)
    setIndex(next)
  }
  return (
    <Example title="点按缩略图，全屏查看">
      <Row>
        {images.map(({ asset, label }, i) => (
          <Pressable key={label} accessibilityRole="button" accessibilityLabel={"预览" + label}
            onPress={() => show(i)} style={({ pressed }) => ({ flex: 1, gap: 6, opacity: pressed ? 0.6 : 1 })}>
            <Image source={asset} resizeMode="contain" style={{ width: "100%", aspectRatio: 1, borderRadius: 8, backgroundColor: colors.background4 }} />
            <Note>{label}{saved.includes(i) ? " · 已模拟保存" : ""}</Note>
          </Pressable>
        ))}
      </Row>
      <Note>双击或捏合缩放，原始大小下左右滑动切换。保存仅作演示，不写入相册。</Note>
      {index !== null && (
        <XGUIGallery open accessibilityLabel={images[index].label} source={{ uri: Image.resolveAssetSource(images[index].asset).uri }}
          onOpenChange={open => { if (!open) show(null) }} onError={() => setFailed(true)}
          onSwipeLeft={() => show((index + 1) % images.length)} onSwipeRight={() => show((index + images.length - 1) % images.length)}
          onSave={() => { if (!failed && !saved.includes(index)) setSaved([...saved, index]) }}
          barCenter={<Text style={{ color: colors.textOnColor }}>{failed ? "图片加载失败" :
            (index + 1) + " / " + images.length + (saved.includes(index) ? " · 已模拟保存" : "")}</Text>} />
      )}
    </Example>
  )
}

export function PreviewBarDemo() {
  const { colors } = useXGUITheme()
  const [mode, setMode] = useState<"图片" | "视频" | null>("图片")
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => setProgress(value => (value + 5) % 105), 500)
    return () => clearInterval(timer)
  }, [playing])
  function select(next: typeof mode) {
    setMode(next)
    setPlaying(false)
    setProgress(0)
    setSaved(false)
  }
  return (
    <Example title="预览模式">
      <Row>
        {(["图片", "视频"] as const).map(label => (
          <XGUIButton key={label} size="mini" variant={mode === label ? "primary" : "secondary"} onPress={() => select(label)}>{label}</XGUIButton>
        ))}
      </Row>
      {mode ? (
        <View style={{ height: 280, borderRadius: 10, overflow: "hidden", backgroundColor: colors.indigo }}>
          {mode === "图片" && <Image source={images[0].asset} style={{ width: 120, height: 120, alignSelf: "center", marginTop: 42, borderRadius: 26 }} />}
          <XGUIPreviewBar onClose={() => select(null)} onSave={() => setSaved(true)} video={mode === "视频" ? {
            playing, onToggle: () => setPlaying(!playing), progress: <XGUIProgress value={progress} style={{ marginHorizontal: 16 }} />,
          } : undefined}>
            <Text style={{ color: colors.textOnColor }}>{saved ? "已模拟保存" : mode === "图片" ? "1 / 1" : progress + "%"}</Text>
          </XGUIPreviewBar>
        </View>
      ) : <Note>预览已关闭。点按上方按钮重新打开。</Note>}
      <Note>播放进度和保存操作均为模拟，不播放真实视频，也不写入相册。</Note>
    </Example>
  )
}
