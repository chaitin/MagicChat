import { useEffect, useId, useRef, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { encodeGifSticker } from "@/lib/gif-sticker"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { ChatTarget } from "../../../shared/sdk-compose"
import { prepareSticker } from "../../../../../shared/sticker-image-processing"

const limitName = (value: string) => Array.from(value).slice(0, 8).join("")
const uncertainMessage = "暂时无法确认上传结果，请重新打开我的收藏核对，避免重复上传。"

export function StickerUploadDialog({
  file,
  target,
  onClose,
}: {
  file: File
  target: ChatTarget
  onClose: () => void
}) {
  const field = useId()
  const { showToast } = useAnimatedToast()
  const [name, setName] = useState("")
  const [preview, setPreview] = useState<{ url: string; bytes: ArrayBuffer }>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const sending = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    active.current = true
    setError("")
    setPreview(undefined)
    void prepareSticker(file, (data, options) => encodeGifSticker(data, options, signal))
      .then(async (blob) => {
        const bytes = await blob.arrayBuffer()
        if (signal.aborted) return
        url = URL.createObjectURL(blob)
        setPreview({ url, bytes })
      })
      .catch((e) => {
        if (!signal.aborted) setError(e instanceof Error ? e.message : "无法制作表情")
      })
    return () => {
      active.current = false
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])
  const count = Array.from(name).length
  const canSubmit = !!preview && !!name.trim() && count <= 8 && !busy && !uncertain
  async function submit() {
    if (!preview || !canSubmit || sending.current) return
    sending.current = true
    setBusy(true)
    setError("")
    try {
      const reply = await window.desktop!.chatTools!.stickerEdit({
        ...target,
        action: "upload",
        name: name.trim(),
        bytes: preview.bytes,
      })
      if (!active.current) return
      if (!reply.ok) {
        if (reply.error.code === "unconfirmed") setUncertain(true)
        else setError(reply.error.message)
        return
      }
      showToast({
        status: "success",
        title: reply.data.syncPending ? "上传成功，请重新打开我的收藏核对" : "已添加到我的收藏",
      })
      onClose()
    } catch {
      if (active.current) setUncertain(true)
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose()
      }}
    >
      <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-auto sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>添加表情</DialogTitle>
          <DialogDescription>上传后的表情图片公开可用，移出收藏不会删除原图。</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="flex h-44 items-center justify-center rounded-lg border bg-muted/40">
            {preview ? (
              <img alt="表情预览" className="size-36 object-contain" src={preview.url} />
            ) : error ? (
              "无法预览"
            ) : (
              <LoaderCircle aria-label="准备表情" className="size-5 animate-spin" />
            )}
          </div>
          <div className="space-y-2">
            <div className="flex justify-between">
              <label htmlFor={field} className="font-medium">
                表情名称
              </label>
              <span className="text-xs text-muted-foreground">{count} / 8</span>
            </div>
            <Input
              id={field}
              autoFocus
              value={name}
              placeholder="例如：收到"
              disabled={busy || uncertain}
              onChange={(e) =>
                setName(
                  (e.nativeEvent as InputEvent).isComposing
                    ? e.currentTarget.value
                    : limitName(e.currentTarget.value),
                )
              }
              onCompositionEnd={(e) => setName(limitName(e.currentTarget.value))}
            />
          </div>
          {(error || uncertain) && (
            <p role="alert" className="text-sm text-destructive">
              {uncertain ? uncertainMessage : error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {uncertain ? "关闭" : "取消"}
            </Button>
            <Button type="submit" disabled={!canSubmit} aria-busy={busy}>
              {busy ? "正在上传" : "添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
