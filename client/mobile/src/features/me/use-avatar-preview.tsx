import { useContext, useEffect, useRef, useState } from "react"
import { Alert } from "react-native"
import * as FileSystem from "expo-file-system/legacy"
import type { Svg } from "react-native-svg"
import { AvatarSource } from "@/components/avatar/avatar-source"
import { AVATAR_IMAGE_BACKGROUND } from "@/components/avatar/avatar-strategy"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { EntityProfile } from "@/domain/entities/entity-profile"
import { MediaLibraryPermissionError, saveImageToMediaLibrary } from "@/data/resources/resource-media-library"
import { XGUIGallery } from "@/xgui"

let sequence = 0
const extensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/png", "png"],
  ["image/gif", "gif"],
])

// 原生 SDK 缓存路径可能没有扩展名。只在用户点击保存后生成临时副本。
export async function saveSDKImage(resource: ResolvedResource, signal: AbortSignal, svg?: Svg | null) {
  const vector = resource.mimeType === "image/svg+xml"
  const ext = vector ? "png" : extensions.get(resource.mimeType?.toLowerCase().split(";")[0] ?? "")
  if (!ext || !FileSystem.cacheDirectory || signal.aborted) throw Error("image_unavailable")
  const uri = FileSystem.cacheDirectory + "sdk-image-" + Date.now() + "-" + ++sequence + "." + ext
  try {
    if (vector) {
      // 相册不接收 SVG；仅在用户点击保存时导出已显示的静态头像，不覆盖 SDK 原图。
      if (!svg) throw Error("image_unavailable")
      const png = await new Promise<string>((resolve) => svg.toDataURL(resolve, { width: 512, height: 512 }))
      if (signal.aborted) return
      if (!png) throw Error("image_unavailable")
      await FileSystem.writeAsStringAsync(uri, png, { encoding: FileSystem.EncodingType.Base64 })
    } else await FileSystem.copyAsync({ from: resource.uri, to: uri })
    await saveImageToMediaLibrary({ ...resource, uri, mimeType: vector ? "image/png" : resource.mimeType }, signal)
  } finally {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
  }
}

export function useAvatarPreview(server: ServerTarget, profile: EntityProfile | null | undefined) {
  const load = useContext(AvatarSource)
  const [photo, setPhoto] = useState<{ resource: ResolvedResource; key: string }>()
  const [saving, setSaving] = useState(false)
  const active = useRef<AbortController | null>(null)
  const svgRef = useRef<Svg>(null)
  const busy = useRef(false)
  const key = JSON.stringify([server.id, server.url, profile?.type, profile?.id, profile?.avatar])
  useEffect(
    () => () => {
      active.current?.abort()
      active.current = null
    },
    [load, key],
  )
  const shown = photo?.key === key ? photo.resource : null
  async function open() {
    if (!load || !profile || busy.current) return
    active.current?.abort()
    const cancel = new AbortController()
    active.current = cancel
    const resource = await load(server, profile, cancel.signal).catch(() => null)
    if (cancel.signal.aborted) return
    if (!resource) return Alert.alert("暂无可预览的头像")
    setPhoto({ key, resource })
  }
  async function save() {
    const signal = active.current?.signal
    if (!shown || !signal || signal.aborted || busy.current) return
    busy.current = true
    setSaving(true)
    try {
      await saveSDKImage(shown, signal, svgRef.current)
      if (!signal.aborted) Alert.alert("头像已保存到系统相册")
    } catch (error) {
      if (!signal.aborted)
        Alert.alert(
          error instanceof MediaLibraryPermissionError
            ? "请在系统设置中允许访问相册"
            : "头像保存失败，请重新打开资料后再试。",
        )
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return {
    onPress: load && profile?.avatar ? open : undefined,
    gallery:
      shown && profile ? (
        <XGUIGallery
          accessibilityLabel={profile.displayName + "的头像"}
          open
          saving={saving}
          onSave={() => void save()}
          source={{
            uri: shown.uri,
            svg: shown.mimeType === "image/svg+xml",
            svgRef,
            imageStyle: { width: "100%", aspectRatio: 1, backgroundColor: AVATAR_IMAGE_BACKGROUND },
          }}
          onOpenChange={(value) => {
            if (!value) {
              active.current?.abort()
              setPhoto(undefined)
            }
          }}
        />
      ) : null,
  }
}
