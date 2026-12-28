import * as React from "react"
import { CellSelection } from "@tiptap/pm/tables"
import { type Editor } from "@tiptap/react"
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  GripVertical,
  Trash,
} from "@/components/icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

type TableMenuKind = "row" | "column"

function useTableMenu(editor: Editor, container: HTMLDivElement | null) {
  const [hoveredCell, setHoveredCell] = React.useState<{
    cell: HTMLElement
    row: HTMLElement
  } | null>(null)
  const [openMenu, setOpenMenu] = React.useState<TableMenuKind | null>(null)
  const [, updatePosition] = React.useReducer((value) => value + 1, 0)

  React.useLayoutEffect(() => {
    if (!container) return

    const handleMouseMove = (event: MouseEvent) => {
      if (openMenu || !(event.target instanceof HTMLElement)) return
      if (event.target.closest(".document-table-handle")) return

      const cell = event.target.closest<HTMLElement>("td, th")
      if (!cell || !editor.view.dom.contains(cell)) {
        setHoveredCell(null)
        return
      }
      const row = cell.closest<HTMLElement>("tr")
      if (row) setHoveredCell({ cell, row })
    }
    const handleMouseLeave = () => {
      if (!openMenu) setHoveredCell(null)
    }

    container.addEventListener("mousemove", handleMouseMove)
    container.addEventListener("mouseleave", handleMouseLeave)
    container.addEventListener("scroll", updatePosition, true)
    window.addEventListener("resize", updatePosition)
    return () => {
      container.removeEventListener("mousemove", handleMouseMove)
      container.removeEventListener("mouseleave", handleMouseLeave)
      container.removeEventListener("scroll", updatePosition, true)
      window.removeEventListener("resize", updatePosition)
    }
  }, [container, editor.view, openMenu])

  return {
    hoveredCell,
    openMenu,
    setHoveredCell,
    setOpenMenu,
  }
}

type HandlePlacement = {
  left: number
  top: number
}

const TABLE_HANDLE_LONG_SIDE = 28
const TABLE_HANDLE_SHORT_SIDE = 20

export function DocumentTableMenu({
  container,
  editor,
}: {
  container: HTMLDivElement | null
  editor: Editor
}) {
  const { hoveredCell, openMenu, setHoveredCell, setOpenMenu } = useTableMenu(
    editor,
    container
  )

  if (!container || !hoveredCell) return null

  const containerRect = container.getBoundingClientRect()
  const table = hoveredCell.cell.closest<HTMLElement>("table")
  if (!table) return null
  const tableRect = table.getBoundingClientRect()
  const rowRect = hoveredCell.row.getBoundingClientRect()
  const cellRect = hoveredCell.cell.getBoundingClientRect()
  const originLeft = containerRect.left + container.clientLeft
  const originTop = containerRect.top + container.clientTop

  const rowHandle: HandlePlacement = {
    left: tableRect.left - originLeft - TABLE_HANDLE_SHORT_SIDE / 2,
    top:
      rowRect.top - originTop + (rowRect.height - TABLE_HANDLE_LONG_SIDE) / 2,
  }

  const columnHandle: HandlePlacement = {
    left:
      cellRect.left -
      originLeft +
      (cellRect.width - TABLE_HANDLE_LONG_SIDE) / 2,
    top: tableRect.top - originTop - TABLE_HANDLE_SHORT_SIDE / 2,
  }

  function handleMenuOpenChange(kind: TableMenuKind, open: boolean) {
    setOpenMenu(open ? kind : null)
    if (!open) setHoveredCell(null)
  }

  return (
    <>
      <TableMenuHandle
        cell={hoveredCell.cell}
        editor={editor}
        isRow={true}
        placement={rowHandle}
        open={openMenu === "row"}
        onOpenChange={(open) => handleMenuOpenChange("row", open)}
      />
      <TableMenuHandle
        cell={hoveredCell.cell}
        editor={editor}
        isRow={false}
        placement={columnHandle}
        open={openMenu === "column"}
        onOpenChange={(open) => handleMenuOpenChange("column", open)}
      />
    </>
  )
}

function getCellPosition(editor: Editor, cell: HTMLElement) {
  const domPosition = editor.view.posAtDOM(cell, 0)
  const $position = editor.state.doc.resolve(domPosition)
  for (let depth = $position.depth; depth > 0; depth -= 1) {
    const node = $position.node(depth)
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      return $position.before(depth)
    }
  }
  return null
}

function selectTableAxis(editor: Editor, cell: HTMLElement, isRow: boolean) {
  const position = getCellPosition(editor, cell)
  if (position === null) return
  const $cell = editor.state.doc.resolve(position)
  const selection = isRow
    ? CellSelection.rowSelection($cell)
    : CellSelection.colSelection($cell)
  editor.view.dispatch(editor.state.tr.setSelection(selection))
}

function TableMenuHandle({
  editor,
  cell,
  isRow,
  placement,
  open,
  onOpenChange,
}: {
  editor: Editor
  cell: HTMLElement
  isRow: boolean
  placement: HandlePlacement
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const style: React.CSSProperties = isRow
    ? {
        left: placement.left,
        top: placement.top,
        width: TABLE_HANDLE_SHORT_SIDE,
        height: TABLE_HANDLE_LONG_SIDE,
      }
    : {
        left: placement.left,
        top: placement.top,
        width: TABLE_HANDLE_LONG_SIDE,
        height: TABLE_HANDLE_SHORT_SIDE,
      }
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={isRow ? "行操作" : "列操作"}
          className="document-table-handle"
          data-open={open}
          data-orientation={isRow ? "vertical" : "horizontal"}
          onPointerDown={() => selectTableAxis(editor, cell, isRow)}
          type="button"
          style={style}
        >
          <GripVertical />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-40">
        {isRow ? (
          <>
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().addRowBefore().run()}
            >
              <ArrowUp />
              在上方插入行
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().addRowAfter().run()}
            >
              <ArrowDown />
              在下方插入行
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().deleteRow().run()}
            >
              <Trash />
              删除当前行
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().addColumnBefore().run()}
            >
              <ArrowLeft />
              在左侧插入列
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().addColumnAfter().run()}
            >
              <ArrowRight />
              在右侧插入列
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => editor.chain().focus().deleteColumn().run()}
            >
              <Trash />
              删除当前列
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
