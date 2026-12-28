import * as React from "react"
import {
  FileCode,
  FileText,
  FolderPlus,
  LoaderCircle,
  Plus,
  Search,
} from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  type ClientDocumentKind,
  type ClientDocumentType,
} from "@/lib/document-data-api"
import type { DocumentTreeNode } from "./document-tree"

export type EditDialogState =
  | {
      documentType?: ClientDocumentType
      kind: ClientDocumentKind
      mode: "create"
      parentId: string | null
    }
  | { mode: "rename"; node: DocumentTreeNode }
  | null

export function DocumentToolbar({
  disabled,
  keyword,
  onCreate,
  onKeywordChange,
}: {
  disabled: boolean
  keyword: string
  onCreate: (
    kind: ClientDocumentKind,
    documentType?: ClientDocumentType
  ) => void
  onKeywordChange: (keyword: string) => void
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
      <div className="relative min-w-52 sm:min-w-64">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="搜索文档"
          className="pl-8"
          onChange={(event) => onKeywordChange(event.target.value)}
          placeholder="搜索文档"
          type="search"
          value={keyword}
        />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button disabled={disabled} type="button">
            <Plus />
            创建
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-50">
          <DropdownMenuItem onSelect={() => onCreate("document", "document")}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-300">
              <FileText className="size-4 text-sky-600 dark:text-sky-300" />
            </span>
            新建文档
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate("document", "markdown")}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-300">
              <FileCode className="size-4" />
            </span>
            新建 Markdown 文档
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate("folder")}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-300">
              <FolderPlus className="size-4 text-amber-600 dark:text-amber-300" />
            </span>
            新建目录
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function DocumentEditDialog({
  disabled,
  onOpenChange,
  onSubmit,
  state,
}: {
  disabled: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (title: string) => Promise<void>
  state: Exclude<EditDialogState, null>
}) {
  const [title, setTitle] = React.useState(
    state.mode === "rename" ? state.node.title : ""
  )
  const kind = state.mode === "create" ? state.kind : state.node.kind
  const label = kind === "folder" ? "目录名称" : "文档标题"
  return (
    <Dialog onOpenChange={onOpenChange} open={state !== null}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {state.mode === "rename"
              ? "重命名"
              : kind === "folder"
                ? "新建目录"
                : state.documentType === "markdown"
                  ? "新建 Markdown 文档"
                  : "新建文档"}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (title.trim()) void onSubmit(title)
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="document-node-title">{label}</Label>
            <Input
              autoFocus
              id="document-node-title"
              maxLength={500}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={
                kind === "folder"
                  ? "无标题目录"
                  : state.mode === "create" && state.documentType === "markdown"
                    ? "无标题 Markdown"
                    : "无标题文档"
              }
              value={title}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={disabled}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={disabled || !title.trim()} type="submit">
              {disabled ? "正在保存" : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DocumentLoadingState() {
  return (
    <Empty className="min-h-0 flex-1 border bg-muted p-8 shadow-xs">
      <EmptyMedia className="text-muted-foreground" variant="icon">
        <LoaderCircle className="animate-spin" />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle className="text-muted-foreground">正在加载文档</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}

export function DocumentErrorState({
  error,
  onRetry,
}: {
  error: string
  onRetry: () => void
}) {
  return (
    <div className="flex h-40 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      <span>{error}</span>
      <Button onClick={onRetry} size="sm" variant="outline">
        重试
      </Button>
    </div>
  )
}
