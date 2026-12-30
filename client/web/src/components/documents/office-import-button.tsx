import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router"
import { Upload, Loader2 } from "@/components/icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  getClientDocumentPath,
  getClientDocument,
} from "@/lib/document-data-api"
import { createClientMessageId } from "@/lib/message-id"

type Format = { extension: string; document_type: string; editable: boolean }
export function OfficeImportButton({ projectId }: { projectId: string }) {
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const [formats, setFormats] = useState<Format[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void fetch("/api/client/documents/formats", {
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        const value = await response.json()
        if (!response.ok || !value.success || !Array.isArray(value.data))
          throw new Error("无法加载支持的文档格式")
        setFormats(value.data)
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          toast.error(
            error instanceof Error ? error.message : "加载文档格式失败"
          )
      })
    return () => controller.abort()
  }, [])
  async function upload(file: File) {
    const ext = file.name.split(".").pop()?.toLowerCase()
    if (!formats.some((f) => f.extension === ext)) {
      toast.error("MagicDoc 不支持该文件格式")
      return
    }
    setBusy(true)
    try {
      const body = new FormData()
      body.set("file", file)
      const response = await fetch(
        `/api/client/projects/${encodeURIComponent(projectId)}/documents/import`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Idempotency-Key": createClientMessageId() },
          body,
        }
      )
      const value = await response.json()
      if (!response.ok || !value.success || !value.data?.id)
        throw new Error(value.error?.message || "导入文档失败")
      const document = await getClientDocument(value.data.id)
      navigate(getClientDocumentPath(document.id, document.documentType))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "导入文档失败")
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <input
        ref={input}
        aria-label="选择要导入的文档"
        type="file"
        hidden
        accept={formats.map((f) => `.${f.extension}`).join(",")}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) void upload(file)
        }}
      />
      <Button
        variant="outline"
        disabled={busy || !formats.length}
        onClick={() => input.current?.click()}
      >
        {busy ? <Loader2 className="animate-spin" /> : <Upload />}
        {busy ? "正在导入…" : "导入文档"}
      </Button>
    </>
  )
}
