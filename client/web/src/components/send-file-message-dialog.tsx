import * as React from "react"
import { FileIcon, LoaderCircle } from "@/components/icons"

import { formatFileSize } from "@/lib/file-format"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

type SendFileMessageDialogProps = {
  conversationName: string
  file: File | null
  onConfirm: () => void
  onOpenChange: (open: boolean) => void
  open: boolean
  sending: boolean
}

export function SendFileMessageDialog({
  conversationName,
  file,
  onConfirm,
  onOpenChange,
  open,
  sending,
}: SendFileMessageDialogProps) {
  const confirmButtonRef = React.useRef<HTMLButtonElement | null>(null)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="gap-5 sm:max-w-md"
        onOpenAutoFocus={(event) => {
          if (!file || sending) {
            return
          }

          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">发送文件</DialogTitle>
          <DialogDescription className="sr-only">
            确认发送文件到当前会话
          </DialogDescription>
        </DialogHeader>
        {file && (
          <div className="grid min-w-0 gap-3">
            <div className="flex min-w-0 items-center gap-3 rounded-md border p-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <FileIcon className="size-5" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{file.name}</p>
                <p className="text-xs text-muted-foreground">
                  {formatFileSize(file.size)}
                </p>
              </div>
            </div>
            <p className="min-w-0 text-sm text-muted-foreground">
              将要发送到{" "}
              <span className="font-medium text-foreground">
                {conversationName}
              </span>
            </p>
          </div>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button disabled={sending} type="button" variant="outline">
              取消
            </Button>
          </DialogClose>
          <Button
            ref={confirmButtonRef}
            disabled={!file || sending}
            onClick={onConfirm}
            type="button"
          >
            {sending && <LoaderCircle className="size-4 animate-spin" />}
            发送
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
