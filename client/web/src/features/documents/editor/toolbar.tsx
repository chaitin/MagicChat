import * as React from "react"
import { type Editor } from "@tiptap/react"
import { toast } from "sonner"
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  PaintRoller,
  Redo,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo,
  Unlink,
} from "@/components/icons"
import { DocumentControlSeparator } from "@/components/documents/document-control-separator"
import { DocumentImage } from "@/components/documents/document-image-extension"
import { DocumentTableInsertMenu } from "@/components/documents/document-table-insert-menu"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { TextColorMenu, TextHighlightMenu } from "./color-menu"

type SelectionRange = { from: number; to: number }

type TextFormatSnapshot = {
  marks: Array<{ attrs: Record<string, unknown>; type: string }>
  textAlign: TextAlignment
}

function captureTextFormat(editor: Editor): TextFormatSnapshot {
  const { doc, selection, storedMarks } = editor.state
  let sourceMarks = selection.empty
    ? (storedMarks ?? selection.$from.marks())
    : null

  if (!selection.empty) {
    doc.nodesBetween(selection.from, selection.to, (node) => {
      if (!sourceMarks && node.isText) sourceMarks = node.marks
    })
  }

  const paragraphAlign = editor.getAttributes("paragraph").textAlign
  const headingAlign = editor.getAttributes("heading").textAlign
  const activeAlign = paragraphAlign ?? headingAlign
  const textAlign: TextAlignment =
    activeAlign === "center" || activeAlign === "right" ? activeAlign : "left"

  return {
    marks: (sourceMarks ?? [])
      .filter((mark) => mark.type.name !== "link")
      .map((mark) => ({ attrs: { ...mark.attrs }, type: mark.type.name })),
    textAlign,
  }
}

function applyTextFormat(editor: Editor, snapshot: TextFormatSnapshot) {
  let chain = editor.chain().focus().unsetAllMarks()
  for (const mark of snapshot.marks) {
    chain = chain.setMark(mark.type, mark.attrs)
  }
  chain =
    snapshot.textAlign === "left"
      ? chain.unsetTextAlign()
      : chain.setTextAlign(snapshot.textAlign)
  chain.run()
}

export function DocumentToolbar({ editor }: { editor: Editor }) {
  const [formatPainterActive, setFormatPainterActive] = React.useState(false)
  const formatPainterRef = React.useRef<TextFormatSnapshot | null>(null)
  const formatPainterSourceRef = React.useRef<SelectionRange | null>(null)
  const paragraphAlign = editor.getAttributes("paragraph").textAlign as
    string | undefined
  const headingAlign = editor.getAttributes("heading").textAlign as
    string | undefined
  const activeAlign = paragraphAlign ?? headingAlign
  const currentAlign =
    activeAlign === "center" || activeAlign === "right" ? activeAlign : "left"

  React.useEffect(() => {
    if (!formatPainterActive) {
      editor.view.dom.classList.remove("document-format-painter-active")
      return
    }

    let animationFrame: number | null = null
    const cancelFormatPainter = () => {
      formatPainterRef.current = null
      formatPainterSourceRef.current = null
      setFormatPainterActive(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancelFormatPainter()
    }
    const handleMouseUp = () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame)
      animationFrame = window.requestAnimationFrame(() => {
        const snapshot = formatPainterRef.current
        const source = formatPainterSourceRef.current
        const { from, to } = editor.state.selection
        if (!snapshot || from === to) return
        if (source && source.from === from && source.to === to) return

        applyTextFormat(editor, snapshot)
        cancelFormatPainter()
      })
    }

    editor.view.dom.classList.add("document-format-painter-active")
    editor.view.dom.addEventListener("keydown", handleKeyDown)
    editor.view.dom.addEventListener("mouseup", handleMouseUp)
    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame)
      editor.view.dom.classList.remove("document-format-painter-active")
      editor.view.dom.removeEventListener("keydown", handleKeyDown)
      editor.view.dom.removeEventListener("mouseup", handleMouseUp)
    }
  }, [editor, formatPainterActive])

  function toggleFormatPainter() {
    if (formatPainterActive) {
      formatPainterRef.current = null
      formatPainterSourceRef.current = null
      setFormatPainterActive(false)
      return
    }

    formatPainterRef.current = captureTextFormat(editor)
    formatPainterSourceRef.current = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    }
    setFormatPainterActive(true)
  }

  function clearFormatting() {
    formatPainterRef.current = null
    formatPainterSourceRef.current = null
    setFormatPainterActive(false)
    editor.chain().focus().unsetAllMarks().clearNodes().run()
  }

  return (
    <div
      aria-label="文档格式工具栏"
      className="flex h-12 shrink-0 items-center justify-center gap-0.5 overflow-x-auto border-b bg-background px-3 py-1.5"
      role="toolbar"
    >
      <ToolbarButton
        disabled={!editor.can().chain().focus().undo().run()}
        label="撤销"
        onClick={() => editor.chain().focus().undo().run()}
      >
        <Undo />
      </ToolbarButton>
      <ToolbarButton
        disabled={!editor.can().chain().focus().redo().run()}
        label="重做"
        onClick={() => editor.chain().focus().redo().run()}
      >
        <Redo />
      </ToolbarButton>
      <DocumentControlSeparator />
      <ToolbarButton
        active={formatPainterActive}
        label={formatPainterActive ? "取消格式刷" : "格式刷"}
        onClick={toggleFormatPainter}
      >
        <PaintRoller />
      </ToolbarButton>
      <ToolbarButton label="清除格式" onClick={clearFormatting}>
        <RemoveFormatting />
      </ToolbarButton>
      <DocumentControlSeparator />
      <ToolbarButton
        active={editor.isActive("bold")}
        label="粗体"
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold />
      </ToolbarButton>
      <ToolbarButton
        active={editor.isActive("italic")}
        label="斜体"
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic />
      </ToolbarButton>
      <ToolbarButton
        active={editor.isActive("underline")}
        label="下划线"
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <Underline />
      </ToolbarButton>
      <ToolbarButton
        active={editor.isActive("strike")}
        label="删除线"
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough />
      </ToolbarButton>
      <TextColorMenu editor={editor} />
      <TextHighlightMenu editor={editor} />
      <DocumentControlSeparator />
      <ToolbarButton
        active={editor.isActive("bulletList")}
        label="无序列表"
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List />
      </ToolbarButton>
      <ToolbarButton
        active={editor.isActive("orderedList")}
        label="有序列表"
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered />
      </ToolbarButton>
      <ToolbarButton
        active={editor.isActive("taskList")}
        label="待办列表"
        onClick={() => editor.chain().focus().toggleTaskList().run()}
      >
        <ListTodo />
      </ToolbarButton>
      <DocumentControlSeparator />
      <TextAlignmentMenu currentAlign={currentAlign} editor={editor} />
      <DocumentControlSeparator />
      <LinkMenu editor={editor} />
      <DocumentControlSeparator />
      <ToolbarButton
        disabled={!editor.can().chain().focus().setHorizontalRule().run()}
        label="插入分割线"
        onClick={() => editor.chain().focus().setHorizontalRule().run()}
      >
        <Minus />
      </ToolbarButton>
      <TableInsertMenu editor={editor} />
      <ImageInsertButton editor={editor} />
    </div>
  )
}

type TextAlignment = "center" | "left" | "right"

const textAlignmentOptions = [
  { icon: AlignLeft, label: "左对齐", value: "left" },
  { icon: AlignCenter, label: "居中对齐", value: "center" },
  { icon: AlignRight, label: "右对齐", value: "right" },
] as const

function TextAlignmentMenu({
  currentAlign,
  editor,
}: {
  currentAlign: TextAlignment
  editor: Editor
}) {
  const currentOption =
    textAlignmentOptions.find((option) => option.value === currentAlign) ??
    textAlignmentOptions[0]
  const CurrentIcon = currentOption.icon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`文本对齐：${currentOption.label}`}
          className="gap-1 px-2"
          size="sm"
          title={currentOption.label}
          type="button"
          variant="ghost"
        >
          <CurrentIcon />
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-32">
        {textAlignmentOptions.map((option) => (
          <DropdownMenuItem
            className={cn(currentAlign === option.value && "bg-muted")}
            key={option.value}
            onSelect={() =>
              editor.chain().focus().setTextAlign(option.value).run()
            }
          >
            <option.icon />
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ImageInsertButton({ editor }: { editor: Editor }) {
  function insertPlaceholder() {
    const inserted = editor
      .chain()
      .focus()
      .insertContent({
        attrs: { alt: "", externalUrl: null, fileId: null },
        type: DocumentImage.name,
      })
      .run()
    if (!inserted) toast.error("无法在当前位置插入图片")
  }

  return (
    <Button
      aria-label="插入图片"
      onClick={insertPlaceholder}
      size="icon-sm"
      title="插入图片"
      type="button"
      variant="ghost"
    >
      <ImagePlus />
    </Button>
  )
}

function TableInsertMenu({ editor }: { editor: Editor }) {
  const canInsert = editor
    .can()
    .chain()
    .focus()
    .insertTable({ cols: 3, rows: 3, withHeaderRow: true })
    .run()

  return (
    <DocumentTableInsertMenu
      disabled={!canInsert}
      onInsert={(rows, columns) => {
        editor
          .chain()
          .focus()
          .insertTable({ cols: columns, rows, withHeaderRow: true })
          .run()
      }}
    />
  )
}

function LinkMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = React.useState(false)
  const [url, setUrl] = React.useState("")
  const linkActive = editor.isActive("link")

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      const href = editor.getAttributes("link").href
      setUrl(typeof href === "string" ? href : "")
    }
    setOpen(nextOpen)
  }

  function applyLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = url.trim()
    if (!value) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run()
      setOpen(false)
      return
    }

    const href = /^(https?:\/\/|mailto:|tel:)/i.test(value)
      ? value
      : `https://${value}`
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run()
    setOpen(false)
  }

  function removeLink() {
    editor.chain().focus().extendMarkRange("link").unsetLink().run()
    setOpen(false)
  }

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label="链接"
          aria-pressed={linkActive || undefined}
          className={cn(linkActive && "bg-muted text-foreground")}
          size="icon-sm"
          title="链接"
          type="button"
          variant="ghost"
        >
          <LinkIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-80 p-3">
        <form className="flex items-center gap-2" onSubmit={applyLink}>
          <Input
            aria-label="链接地址"
            autoFocus
            onChange={(event) => setUrl(event.target.value)}
            placeholder="输入链接地址"
            value={url}
          />
          <Button size="sm" type="submit">
            应用
          </Button>
          {linkActive && (
            <Button
              aria-label="移除链接"
              onClick={removeLink}
              size="icon-sm"
              title="移除链接"
              type="button"
              variant="ghost"
            >
              <Unlink />
            </Button>
          )}
        </form>
      </PopoverContent>
    </Popover>
  )
}

function ToolbarButton({
  active = false,
  children,
  className,
  disabled = false,
  label,
  onClick,
}: {
  active?: boolean
  children: React.ReactNode
  className?: string
  disabled?: boolean
  label: string
  onClick: () => void
}) {
  return (
    <Button
      aria-label={label}
      aria-pressed={active || undefined}
      className={cn(active && "bg-muted text-foreground", className)}
      disabled={disabled}
      onClick={onClick}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  )
}
