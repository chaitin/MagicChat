import { useEffect, useId, useRef, useState } from "react"
import type { Client } from "@sdk"
import { LoaderCircle } from "@/components/icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { readAttachmentBlob } from "@/sdk/read-attachment-blob"
import { prepareSticker } from "./sticker-image-processing"
import { stickerError, uploadNeedsConfirmation } from "./sticker-actions"

type Source = File | { fileId: string }

const maxNameLength = 8

function limitName(value: string) {
  return Array.from(value).slice(0, maxNameLength).join("")
}

async function readSource(client: Client, source: Source, signal: AbortSignal) {
  if (source instanceof File) return source
  return readAttachmentBlob(client, source.fileId, signal)
}

export function StickerUploadDialog({
  source,
  client,
  onClose,
}: {
  source: Source
  client: Client
  onClose: () => void
}) {
  const field = useId()
  const [name, setName] = useState("")
  const [preview, setPreview] = useState<{ url: string; blob: Blob }>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const upload = useRef<AbortController | null>(null)
  const active = useRef(true)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    active.current = true
    let url: string | undefined
    void (async () => {
      try {
        const original = await readSource(client, source, signal).catch(() => {
          throw Error("无法读取原图，附件可能已过期")
        })
        if (signal.aborted) return
        const blob = await prepareSticker(original)
        if (signal.aborted) return
        url = URL.createObjectURL(blob)
        setPreview({ url, blob })
      } catch (e) {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : "无法制作表情")
      }
    })()
    return () => {
      active.current = false
      controller.abort()
      upload.current?.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [client, source])
  const count = Array.from(name).length
  const canSubmit =
    !!preview && !!name.trim() && count <= maxNameLength && !busy && !uncertain
  function close() {
    if (upload.current) {
      upload.current.abort()
      upload.current = null
      toast.info(
        "已停止等待，上传可能已完成。请重新打开我的收藏核对，避免重复上传。"
      )
    }
    onClose()
  }
  async function submit() {
    if (!preview || !canSubmit || upload.current) return
    const controller = new AbortController()
    upload.current = controller
    setBusy(true)
    setError("")
    try {
      const result = await client.stickers.upload(
        { name: name.trim(), source: preview.blob },
        { signal: controller.signal }
      )
      if (!active.current || controller.signal.aborted) return
      if (result.syncPending) toast.info("上传成功，请重新打开我的收藏核对")
      else toast.success("已添加到我的收藏")
      onClose()
    } catch (e) {
      if (!active.current || controller.signal.aborted) return
      if (uploadNeedsConfirmation(e)) {
        setUncertain(true)
        setError("暂时无法确认上传结果，请重新打开我的收藏核对，避免重复上传。")
      } else setError(stickerError(e))
    } finally {
      if (upload.current === controller) {
        upload.current = null
        if (active.current) setBusy(false)
      }
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90dvh] overflow-auto sm:max-w-sm"
      >
        <DialogHeader>
          <DialogTitle>添加表情</DialogTitle>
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
              <img
                alt="表情预览"
                src={preview.url}
                className="size-36 object-contain"
              />
            ) : error ? (
              <span className="text-sm text-muted-foreground">无法预览</span>
            ) : (
              <LoaderCircle
                className="size-5 animate-spin"
                aria-label="准备表情"
              />
            )}
          </div>
          <div className="space-y-2">
            <div className="flex justify-between">
              <label htmlFor={field} className="font-medium">
                表情名称
              </label>
              <span className="text-xs text-muted-foreground">
                {count} / {maxNameLength}
              </span>
            </div>
            <Input
              id={field}
              autoFocus
              value={name}
              placeholder="例如：收到"
              disabled={busy || uncertain}
              onChange={(e) => {
                const value = e.currentTarget.value
                setName(
                  (e.nativeEvent as InputEvent).isComposing
                    ? value
                    : limitName(value)
                )
              }}
              onCompositionEnd={(e) =>
                setName(limitName(e.currentTarget.value))
              }
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {uncertain ? "关闭" : "取消"}
            </Button>
            <Button type="submit" disabled={!canSubmit} aria-busy={busy}>
              {busy ? (
                <>
                  <LoaderCircle aria-hidden="true" className="animate-spin" />
                  正在上传
                </>
              ) : (
                "添加"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
