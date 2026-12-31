import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AppState, Modal } from "react-native"
import { useIsFocused } from "expo-router"
import type { AttachmentResourceReference, ResolvedResource, ResourceLoadState } from "@/core/resource-models"
import { MediaLibraryPermissionError, saveSDKMedia } from "@/data/resources/resource-media-library"
import { buildImagePreviewGallery } from "@/features/image-preview/image-preview-gallery"
import { ImagePreviewView } from "@/features/image-preview/image-preview-view"
import { VideoPreviewView, type DownloadState } from "@/features/video-preview/video-preview-view"
import { useXGUIToast } from "@/xgui"
import { createAttachmentScope } from "./attachment-scope"
import { LivePage } from "@/navigation/session-page"
import { prepare, type useSDKAttachments } from "./use-attachments"
import type { useSDKHistory } from "@/features/conversation/history/use-history"

type Media = ReturnType<typeof useSDKAttachments>
type Props = {
  media: Media
  history?: Pick<ReturnType<typeof useSDKHistory>, "hasOlder" | "olderCursor" | "fetchOlder">
  routed?: boolean
}

export function AttachmentPreview({ media, history, routed }: Props) {
  const file = media.preview
  if (!file) return null
  const video = file.kind === "video"
  const view = video ? (
    <Video key={file.fileId} media={media} file={file} />
  ) : (
    <Images media={media} file={file} history={history} />
  )
  if (routed)
    return (
      <LivePage kind={video ? "video-preview" : "image-preview"} onDismiss={media.closePreview}>
        {view}
      </LivePage>
    )
  return (
    <Modal visible statusBarTranslucent navigationBarTranslucent onRequestClose={media.closePreview} animationType="fade">
      {view}
    </Modal>
  )
}

function usePreviewActive() {
  const focused = useIsFocused()
  const [foreground, setForeground] = useState(AppState.currentState === "active")
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"))
    return () => sub.remove()
  }, [])
  return foreground && focused
}

function useAlbumSave(kind: "图片" | "视频", client: Media["client"]) {
  const [saving, setSaving] = useState(false)
  const saveRequest = useRef<AbortController | null>(null)
  const toast = useXGUIToast()
  useLayoutEffect(() => () => saveRequest.current?.abort(), [client])

  async function save(resource?: ResolvedResource | null) {
    if (!resource || saveRequest.current) return
    const request = new AbortController()
    saveRequest.current = request
    setSaving(true)
    try {
      await saveSDKMedia(resource, request.signal)
      if (!request.signal.aborted)
        toast.show({ message: kind + "已保存到系统相册", modal: false, type: "text", duration: 1000 })
    } catch (error) {
      if (!request.signal.aborted)
        toast.show({
          message: error instanceof MediaLibraryPermissionError
            ? "请在系统设置中允许即应访问相册"
            : kind + "保存失败，请重试",
          type: "error",
          modal: false,
        })
    } finally {
      saveRequest.current = null
      if (!request.signal.aborted) setSaving(false)
    }
  }
  return { save, saving }
}

function Images({ media, history, file }: Props & { file: AttachmentResourceReference }) {
  const active = usePreviewActive()
  const seekGeneration = useRef(0)
  const { client, refs, messages, closePreview } = media
  const gallery = useMemo(() => buildImagePreviewGallery(messages ?? []), [messages])
  const id = messages ? media.messageId : undefined
  const index = gallery.findIndex((item) => item.messageId === id && item.fileId === file.fileId)
  const current = id ? gallery[index] : undefined
  const fileId = current?.fileId ?? file.fileId
  const [states, setStates] = useState(new Map<string, ResourceLoadState>())
  const [seeking, setSeeking] = useState(false)
  const { save, saving } = useAlbumSave("图片", client)
  const scope = useRef<ReturnType<typeof createAttachmentScope> | null>(null)
  const toast = useXGUIToast()
  const originalVisible = !id || !!current
  if (!active && seeking) setSeeking(false)
  useLayoutEffect(() => {
    const resources = createAttachmentScope(client.attachments, (key, value) =>
      setStates((before) => {
        const next = new Map(before)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      }),
    )
    scope.current = resources
    return () => {
      resources.close()
      scope.current = null
    }
  }, [client])
  const savingWhileHidden = !active && saving
  useLayoutEffect(() => {
    if (!originalVisible) return closePreview()
    const resources = scope.current
    if (!resources) return
    if (!active) {
      seekGeneration.current++
      // 相册权限弹窗也可能让应用暂时失焦。保留正在保存的原图，结束后立即归还。
      resources.keep(new Set(savingWhileHidden ? [fileId] : []))
      return
    }
    const ids = new Set([fileId])
    if (index >= 0)
      for (const item of [gallery[index - 1], gallery[index + 1]]) if (item) ids.add(item.fileId)
    resources.keep(ids)
    for (const key of ids) {
      const ref = refs.get(key)
      if (ref) void resources.ensure(ref).catch(() => {})
    }
  }, [active, savingWhileHidden, index, gallery, fileId, refs, originalVisible, closePreview])
  const previous = gallery[index - 1]
  const next = index >= 0 ? gallery[index + 1] : undefined
  async function showPrevious() {
    if (previous) return media.selectImage(previous)
    if (!history || seeking || !history.hasOlder) return
    setSeeking(true)
    const owner = scope.current
    const generation = ++seekGeneration.current
    let cursor = history.olderCursor
    try {
      while (owner && owner === scope.current) {
        const result = await history.fetchOlder()
        if (owner !== scope.current || generation !== seekGeneration.current) return
        if (result.isError) {
          toast.show({ type: "error", message: "加载更早图片失败，请重试", modal: false })
          return
        }
        const images = buildImagePreviewGallery(result.messages)
        const before = images[images.findIndex((item) => item.messageId === id && item.fileId === file.fileId) - 1]
        if (before) return media.selectImage(before)
        const edge = result.messages.at(-1)?.seq
        if (!result.more || !edge || (cursor && edge >= cursor)) return
        cursor = edge
      }
    } finally {
      if (owner === scope.current && generation === seekGeneration.current) setSeeking(false)
    }
  }
  const state = states.get(fileId)
  if (!active || !originalVisible) return null
  return (
    <ImagePreviewView
      key={id ?? fileId}
      resource={state?.resource ?? null}
      error={state?.error}
      isSaving={saving}
      onClose={closePreview}
      onSave={() => save(state?.resource)}
      onError={() => {
        scope.current?.drop(fileId)
        setStates((before) =>
          new Map(before).set(fileId, {
            resource: null,
            status: "error",
            error: Error("图片无法显示，请重新加载"),
          }),
        )
      }}
      onRetry={() => {
        const ref = refs.get(fileId)
        if (ref) void scope.current?.ensure(ref).catch(() => {})
      }}
      onSwipeLeft={next && !saving && !seeking ? () => media.selectImage(next) : undefined}
      onSwipeRight={!saving && !seeking && (previous || history?.hasOlder) ? showPrevious : undefined}
    />
  )
}

function Video({
  media: { client, closePreview },
  file,
}: {
  media: Media
  file: AttachmentResourceReference
}) {
  const active = usePreviewActive()
  const { saving, save } = useAlbumSave("视频", client)
  const [attempt, retry] = useState(0)
  const [playbackAttempt, replay] = useState(0)
  const [state, setState] = useState<DownloadState>({ status: "preparing" })
  const { fileId, expectedSizeBytes, mimeType } = file
  const downloading = state.status === "downloading" || state.status === "preparing"
  if (!active && downloading) setState({ status: "cancelled" })
  const cancelled = state.status === "cancelled"
  useEffect(() => {
    if (cancelled) return
    const scope = createAttachmentScope(
      client.attachments,
      (_, value) => {
        if (value?.resource) setState({ status: "ready", resource: value.resource })
        else if (value?.error)
          setState({ status: "error", message: "视频下载失败，请检查网络和可用存储空间后重试" })
      },
      prepare,
    )
    const stop = client.subscribe((event) => {
      if (event.name !== "attachment.changed") return
      const data = event.data
      if (data.fileId !== fileId || data.status !== "downloading") return
      setState((old) =>
        old.status === "ready" || old.status === "cancelled"
          ? old
          : {
              status: "downloading",
              progress: {
                bytesWritten: data.downloadedBytes,
                totalBytes: data.sizeBytes || expectedSizeBytes,
              },
            },
      )
    })
    void scope
      .ensure({ type: "attachment", kind: "video", fileId, mimeType, expectedSizeBytes })
      .catch(() => {})
    return () => {
      stop()
      scope.close()
    }
  }, [client, attempt, cancelled, fileId, expectedSizeBytes, mimeType])
  return (
    <VideoPreviewView
      state={state}
      active={active}
      saving={saving}
      onSave={active && state.status === "ready" ? () => save(state.resource) : undefined}
      canRetry
      playbackAttempt={playbackAttempt}
      close={closePreview}
      retryPlayback={() => replay((n) => n + 1)}
      retry={() => {
        setState({ status: "preparing" })
        retry((n) => n + 1)
      }}
    />
  )
}
