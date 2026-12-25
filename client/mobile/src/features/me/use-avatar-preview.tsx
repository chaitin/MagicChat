import { useContext, useEffect, useRef, useState } from "react"
import { Alert } from "react-native"
import type { Svg } from "react-native-svg"
import { AvatarSource } from "@/components/avatar/avatar-source"
import { AVATAR_IMAGE_BACKGROUND } from "@/components/avatar/avatar-strategy"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { EntityProfile } from "@/domain/entities/entity-profile"
import { MediaLibraryPermissionError, saveSDKMedia } from "@/data/resources/resource-media-library"
import { XGUIGallery } from "@/xgui"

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
      await saveSDKMedia(shown, signal, svgRef.current)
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
