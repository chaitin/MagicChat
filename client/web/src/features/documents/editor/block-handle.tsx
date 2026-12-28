import * as React from "react"
import { DragHandle } from "@tiptap/extension-drag-handle-react"
import { type Editor } from "@tiptap/react"
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  TextColor,
  Code,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  ListTodo,
  Paintbrush,
  Pilcrow,
  Quote,
  Trash,
} from "@/components/icons"
import { documentBlockBackgroundTypes } from "@/components/documents/document-block-background-extension"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { activeBlockPluginKey } from "./decorations"
import { DocumentColorPaletteItems } from "./color-menu"

type BlockFormat =
  | "paragraph"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "bullet-list"
  | "ordered-list"
  | "task-list"
  | "blockquote"
  | "code-block"

const blockHandleButtonClassName =
  "cursor-grab bg-transparent text-muted-foreground/60 shadow-none hover:bg-secondary hover:text-foreground active:cursor-grabbing aria-expanded:bg-secondary aria-expanded:text-foreground"

export function DocumentBlockHandle({ editor }: { editor: Editor }) {
  const [handleHovered, setHandleHovered] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [activeBlock, setActiveBlock] = React.useState<{
    nodeSize: number
    pos: number
  } | null>(null)

  const handleNodeChange = React.useCallback(
    ({ node, pos }: { node: { nodeSize: number } | null; pos: number }) => {
      if (node) setActiveBlock({ nodeSize: node.nodeSize, pos })
    },
    []
  )

  React.useLayoutEffect(() => {
    const highlighted = handleHovered || menuOpen
    const nextActiveBlockPos =
      highlighted && activeBlock ? activeBlock.pos : null
    if (activeBlockPluginKey.getState(editor.state) === nextActiveBlockPos)
      return

    editor.view.dispatch(
      editor.state.tr.setMeta(activeBlockPluginKey, nextActiveBlockPos)
    )
  }, [activeBlock, editor, handleHovered, menuOpen])

  function handleMenuOpenChange(open: boolean) {
    setMenuOpen(open)
    editor.commands.setMeta("lockDragHandle", open)
  }

  function insertParagraph(position: "after" | "before") {
    if (!activeBlock) return
    const paragraph = editor.schema.nodes.paragraph
    if (!paragraph) return

    const insertPos =
      position === "before"
        ? activeBlock.pos
        : activeBlock.pos + activeBlock.nodeSize
    editor.view.dispatch(
      editor.state.tr.insert(insertPos, paragraph.create()).scrollIntoView()
    )
    editor.commands.focus(insertPos + 1)
  }

  function setBlockTextColor(color: string | null) {
    if (!activeBlock) return
    const chain = editor.chain().focus().setNodeSelection(activeBlock.pos)
    if (color) chain.setColor(color).run()
    else chain.unsetColor().run()
  }

  function setBlockBackgroundColor(color: string | null) {
    if (!activeBlock) return
    const node = editor.state.doc.nodeAt(activeBlock.pos)
    if (!node || !documentBlockBackgroundTypes.includes(node.type.name)) return

    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(activeBlock.pos, undefined, {
        ...node.attrs,
        blockBackgroundColor: color,
      })
    )
    editor.commands.focus()
  }

  function deleteBlock() {
    if (!activeBlock) return
    editor
      .chain()
      .focus()
      .setNodeSelection(activeBlock.pos)
      .deleteSelection()
      .run()
  }

  function transformBlock(format: BlockFormat) {
    if (!activeBlock) return
    const node = editor.state.doc.nodeAt(activeBlock.pos)
    if (!node) return

    let selectionPos = activeBlock.pos + 1
    let selectionNode = node
    while (!selectionNode.isTextblock && selectionNode.firstChild) {
      selectionNode = selectionNode.firstChild
      selectionPos += 1
    }
    editor.commands.setTextSelection(selectionPos)

    if (editor.isActive("bulletList")) {
      editor.chain().focus().toggleBulletList().run()
    }
    if (editor.isActive("orderedList")) {
      editor.chain().focus().toggleOrderedList().run()
    }
    if (editor.isActive("taskList")) {
      editor.chain().focus().toggleTaskList().run()
    }
    if (editor.isActive("blockquote")) {
      editor.chain().focus().toggleBlockquote().run()
    }
    if (editor.isActive("codeBlock")) {
      editor.chain().focus().toggleCodeBlock().run()
    }

    editor.chain().focus().setParagraph().run()

    switch (format) {
      case "paragraph":
        return
      case "heading-1":
        editor.chain().focus().setHeading({ level: 1 }).run()
        return
      case "heading-2":
        editor.chain().focus().setHeading({ level: 2 }).run()
        return
      case "heading-3":
        editor.chain().focus().setHeading({ level: 3 }).run()
        return
      case "bullet-list":
        editor.chain().focus().toggleBulletList().run()
        return
      case "ordered-list":
        editor.chain().focus().toggleOrderedList().run()
        return
      case "task-list":
        editor.chain().focus().toggleTaskList().run()
        return
      case "blockquote":
        editor.chain().focus().toggleBlockquote().run()
        return
      case "code-block":
        editor.chain().focus().toggleCodeBlock().run()
    }
  }

  return (
    <DragHandle
      className="document-block-handle"
      editor={editor}
      onNodeChange={handleNodeChange}
    >
      <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label="块操作"
            className={blockHandleButtonClassName}
            onMouseEnter={() => setHandleHovered(true)}
            onMouseLeave={() => setHandleHovered(false)}
            size="icon-xs"
            title="点击打开菜单，拖动调整位置"
            type="button"
            variant="secondary"
          >
            <GripVertical className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44" side="left">
          <DropdownMenuItem onSelect={() => insertParagraph("before")}>
            <ArrowUp />
            在上方插入一行
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => insertParagraph("after")}>
            <ArrowDown />
            在下方插入一行
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ArrowLeftRight />
              格式转换
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-40">
              <DropdownMenuItem onSelect={() => transformBlock("paragraph")}>
                <Pilcrow />
                正文
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("heading-1")}>
                <Heading1 />
                一级标题
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("heading-2")}>
                <Heading2 />
                二级标题
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("heading-3")}>
                <Heading3 />
                三级标题
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => transformBlock("bullet-list")}>
                <List />
                无序列表
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("ordered-list")}>
                <ListOrdered />
                有序列表
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("task-list")}>
                <ListTodo />
                待办列表
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("blockquote")}>
                <Quote />
                引用
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => transformBlock("code-block")}>
                <Code />
                代码块
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Paintbrush />
              段落背景
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-auto">
              <DocumentColorPaletteItems
                label="段落背景"
                onColorSelect={setBlockBackgroundColor}
                resetLabel="无段落背景"
                resetSwatchClassName="bg-background"
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <TextColor />
              文字颜色
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-auto">
              <DocumentColorPaletteItems
                label="文字颜色"
                onColorSelect={setBlockTextColor}
                resetLabel="默认颜色"
                resetSwatchClassName="bg-foreground"
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={deleteBlock} variant="destructive">
            <Trash />
            删除块
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </DragHandle>
  )
}
