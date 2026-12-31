import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AppState, Platform } from "react-native"
import * as FileSystem from "expo-file-system/legacy"
import type { AttachmentResourceReference, ResourceLoadState } from "@/core/resource-models"
import { getAttachmentCacheExtension } from "@/data/resources/resource-file-extension"
import { openResourceExternally } from "@/data/resources/resource-opener"
import { collectMessageResources, getMessageImageFileIds, getMessageImageResourceIds, type MessageResourceSource } from "@/domain/messages/message-presenter"
import type { SDKClient, HeldFile } from "@/adapters/sdk/contracts"
import { createAttachmentScope } from "./attachment-scope"

type AttachmentClient = Pick<SDKClient, "subscribe"> & {
  attachments: Pick<SDKClient["attachments"], "acquire">
}

let sequence = 0
// Android 的文件分享器不能暴露 no_backup 目录，iOS 播放器需要正确的扩展名。
// 通过原生异步复制产生短期副本，不把文件内容读进 JS，也不采用远端文件名作为路径。
export async function prepare(file: HeldFile, ref: AttachmentResourceReference) {
  if (ref.kind !== "file" && !(Platform.OS === "ios" && (ref.kind === "voice" || ref.kind === "video"))) {
    return { uri: file.localUri }
  }
  if (!FileSystem.cacheDirectory) throw Error("cache_unavailable")
  const uri =
    FileSystem.cacheDirectory +
    "sdk-open-" +
    Date.now() +
    "-" +
    ++sequence +
    getAttachmentCacheExtension(ref, "")
  const dispose = () => FileSystem.deleteAsync(uri, { idempotent: true })
  try {
    await FileSystem.copyAsync({ from: file.localUri, to: uri })
    return { uri, dispose }
  } catch (error) {
    await dispose().catch(() => {})
    throw error
  }
}

export function useSDKAttachments(
  client: AttachmentClient,
  messages: readonly MessageResourceSource[],
  visible: ReadonlySet<string>,
  focused = true,
) {
  const [foreground, setForeground] = useState(() => AppState.currentState !== "background")
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setForeground(state === "active"))
    return () => sub.remove()
  }, [])
  const refs = useMemo(
    () => new Map(collectMessageResources(messages).map((ref) => [ref.fileId, ref])),
    [messages],
  )
  return useAttachmentResources(client, refs, messages, focused && foreground ? visible : undefined)
}

export function useAttachmentResources(
  client: AttachmentClient,
  refs: ReadonlyMap<string, AttachmentResourceReference>,
  messages?: readonly MessageResourceSource[],
  visible?: ReadonlySet<string>,
) {
  const [states, setStates] = useState(new Map<string, ResourceLoadState>())
  const [imageWindow, setImageWindow] = useState<ReadonlySet<string>>(() => new Set())
  const [target, setTarget] = useState<{ fileId: string; messageId?: string } | null>(null)
  const [error, setError] = useState("")
  const opened = useRef<string | null>(null)
  const scope = useRef<ReturnType<typeof createAttachmentScope> | null>(null)
  const preview =
    target &&
    (!messages ||
      !target.messageId ||
      messages.some(
        (message) =>
          message.id === target.messageId &&
          (getMessageImageFileIds(message.body).includes(target.fileId) ||
            (message.body.type === "video" && message.body.fileId === target.fileId)),
      ))
      ? refs.get(target.fileId)
      : undefined

  useEffect(() => {
    const resources = createAttachmentScope(
      client.attachments,
      (id, state) => {
        setStates((previous) => {
          const next = new Map(previous)
          if (state) next.set(id, state)
          else next.delete(id)
          return next
        })
      },
      prepare,
    )
    scope.current = resources
    const stop = client.subscribe((event) => {
      if (event.name !== "attachment.changed") return
      const state = event.data
      if (state.status === "expired" || state.status === "not_downloaded") {
        resources.drop(state.fileId)
        setTarget((value) => (value?.fileId === state.fileId ? null : value))
      }
    })
    return () => {
      scope.current = null
      stop()
      resources.close()
    }
  }, [client])

  useEffect(() => {
    const resources = scope.current
    if (!resources) return
    const keep = new Set<string>()
    for (const message of (visible?.size ? messages : undefined) ?? []) {
      const body = message.body
      if (!visible?.has(message.id)) continue
      if (body.type === "voice" && refs.has(body.fileId)) keep.add(body.fileId)
      for (const id of getMessageImageResourceIds(body)) {
        const ref = refs.get(id)
        if (!ref) continue
        keep.add(id)
        void resources.ensure(ref).catch(() => {})
      }
    }
    // 先处理真正可见的附件。预加载只能扩大图片范围，不推进已读，也不提前加载语音。
    if (visible) {
      for (const id of imageWindow) {
        if (keep.has(id)) continue
        const ref = refs.get(id)
        if (ref?.kind !== "image") continue
        keep.add(id)
        void resources.ensure(ref).catch(() => {})
      }
    }
    if (opened.current && refs.has(opened.current)) keep.add(opened.current)
    resources.keep(keep)
  }, [messages, visible, refs, imageWindow])

  const open = useCallback(
    async (fileId: string, messageId?: string) => {
      const resources = scope.current,
        ref = refs.get(fileId)
      if (!resources || !ref) return
      if (ref.kind === "file") {
        if (opened.current) return
        opened.current = fileId
      }
      setError("")
      if (ref.kind === "image" || ref.kind === "video") {
        setTarget({ fileId, messageId })
        return
      }
      try {
        const local = await resources.ensure(ref)
        if (ref.kind === "file" && scope.current === resources && AppState.currentState === "active")
          await openResourceExternally(local)
      } catch (error) {
        if (scope.current === resources && (error as { code?: string })?.code !== "cancelled")
          setError("无法打开附件，请检查网络、存储空间或本机查看器。")
      } finally {
        if (ref.kind === "file") {
          opened.current = null
          resources.drop(fileId)
        }
      }
    },
    [refs],
  )
  const invalidate = useCallback((id: string) => {
    scope.current?.drop(id)
    setError("附件无法显示或播放，请重新打开。")
  }, [])
  const closePreview = useCallback(() => setTarget(null), [])
  // 翻图后更新当前文件和消息两个标识，防止撤回最初打开的图片误关现在的图片。
  const selectImage = useCallback((item: { messageId: string; fileId: string }) => {
    setTarget((previous) => (previous ? { fileId: item.fileId, messageId: item.messageId } : null))
  }, [])
  return {
    onImageWindowChange: setImageWindow,
    selectImage,
    states,
    error,
    open,
    invalidate,
    preview,
    closePreview,
    client,
    refs,
    messages,
    messageId: target?.messageId,
  }
}
