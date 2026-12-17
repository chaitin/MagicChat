import * as React from "react"
import { useDraggable, useDroppable } from "@dnd-kit/core"
import {
  Ellipsis,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Trash2,
} from "lucide-react"
import { Link } from "react-router"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { getDirectorySelectionPath } from "@/components/contacts/contact-directory"
import { formatDocumentModifiedTime } from "@/lib/activity-time"
import {
  getClientDocumentPath,
  type ClientDocumentKind,
  type ClientDocumentType,
} from "@/lib/document-data-api"
import { cn } from "@/lib/utils"
import type { DocumentTreeNode, DocumentDropTarget } from "./document-tree"

type CreateDocumentNode = (
  kind: ClientDocumentKind,
  parentId: string,
  documentType?: ClientDocumentType
) => void

export function DocumentTree({
  activeId,
  blockedParentIds,
  depth,
  draggingDisabled,
  expandedFolderIds,
  items,
  onCreate,
  onDelete,
  onFolderOpenChange,
  onRename,
  parentId,
  searching,
}: {
  activeId: string | null
  blockedParentIds: Set<string>
  depth: number
  draggingDisabled: boolean
  expandedFolderIds: Set<string>
  items: DocumentTreeNode[]
  onCreate: CreateDocumentNode
  onDelete: (node: DocumentTreeNode) => void
  onFolderOpenChange: (folderId: string, open: boolean) => void
  onRename: (node: DocumentTreeNode) => void
  parentId: string | null
  searching: boolean
}) {
  return (
    <>
      {items.map((node, index) => (
        <React.Fragment key={node.id}>
          <DocumentDropPosition
            depth={depth}
            disabled={
              activeId === null ||
              draggingDisabled ||
              (parentId !== null && blockedParentIds.has(parentId))
            }
            index={index}
            parentId={parentId}
          />
          <DocumentTreeItem
            activeId={activeId}
            blockedParentIds={blockedParentIds}
            depth={depth}
            draggingDisabled={draggingDisabled}
            expandedFolderIds={expandedFolderIds}
            node={node}
            onCreate={onCreate}
            onDelete={onDelete}
            onFolderOpenChange={onFolderOpenChange}
            onRename={onRename}
            rowDropTarget={
              node.kind === "folder"
                ? { folderId: node.id, kind: "folder" }
                : { index: index + 1, kind: "position", parentId }
            }
            searching={searching}
          />
        </React.Fragment>
      ))}
      <DocumentDropPosition
        depth={depth}
        disabled={
          activeId === null ||
          draggingDisabled ||
          (parentId !== null && blockedParentIds.has(parentId))
        }
        index={items.length}
        parentId={parentId}
      />
    </>
  )
}

function DocumentTreeItem(props: {
  activeId: string | null
  blockedParentIds: Set<string>
  depth: number
  draggingDisabled: boolean
  expandedFolderIds: Set<string>
  node: DocumentTreeNode
  onCreate: CreateDocumentNode
  onDelete: (node: DocumentTreeNode) => void
  onFolderOpenChange: (folderId: string, open: boolean) => void
  onRename: (node: DocumentTreeNode) => void
  rowDropTarget: DocumentDropTarget
  searching: boolean
}) {
  const { node } = props
  const open =
    node.kind === "folder" &&
    (props.searching || props.expandedFolderIds.has(node.id))
  if (node.kind === "document") {
    return (
      <DocumentTreeRow {...props} folderDropDisabled={false} open={false} />
    )
  }
  return (
    <Collapsible
      onOpenChange={(nextOpen) => {
        if (!props.searching) props.onFolderOpenChange(node.id, nextOpen)
      }}
      open={open}
    >
      <DocumentTreeRow
        {...props}
        folderDropDisabled={props.blockedParentIds.has(node.id)}
        open={open}
      />
      <CollapsibleContent role="group">
        <DocumentTree
          {...props}
          depth={props.depth + 1}
          items={node.children}
          parentId={node.id}
        />
      </CollapsibleContent>
    </Collapsible>
  )
}

function DocumentTreeRow({
  activeId,
  depth,
  draggingDisabled,
  folderDropDisabled,
  node,
  onCreate,
  onDelete,
  onRename,
  open,
  rowDropTarget,
}: {
  activeId: string | null
  depth: number
  draggingDisabled: boolean
  folderDropDisabled: boolean
  node: DocumentTreeNode
  onCreate: CreateDocumentNode
  onDelete: (node: DocumentTreeNode) => void
  onRename: (node: DocumentTreeNode) => void
  open: boolean
  rowDropTarget: DocumentDropTarget
}) {
  const {
    attributes,
    isDragging,
    listeners,
    setNodeRef: setDragRef,
  } = useDraggable({ disabled: draggingDisabled, id: node.id })
  const { isOver, setNodeRef: setDropRef } = useDroppable({
    data: rowDropTarget,
    disabled:
      activeId === null ||
      activeId === node.id ||
      draggingDisabled ||
      (node.kind === "folder" && folderDropDisabled),
    id: `${node.kind}:${node.id}`,
  })
  const setRowRef = React.useCallback(
    (element: HTMLDivElement | null) => {
      setDragRef(element)
      setDropRef(element)
    },
    [setDragRef, setDropRef]
  )
  const NodeIcon =
    node.kind === "folder"
      ? open
        ? FolderOpen
        : Folder
      : node.documentType === "markdown"
        ? FileCode2
        : FileText
  const name = (
    <>
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-md",
          node.kind === "folder"
            ? "bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-300"
            : "bg-sky-50 text-(--weui-link) dark:bg-sky-950/60 dark:text-(--weui-link)"
        )}
      >
        <NodeIcon className="size-5" />
      </span>
      <span
        className={cn(
          "min-w-0 truncate font-medium transition-colors",
          node.kind === "document" &&
            "group-focus-within/name:text-(--weui-link) group-hover/name:text-(--weui-link)"
        )}
      >
        {node.title}
      </span>
    </>
  )
  return (
    <div
      ref={setRowRef}
      {...attributes}
      {...listeners}
      aria-expanded={node.kind === "folder" ? open : undefined}
      aria-level={depth + 1}
      className={cn(
        "group flex min-h-11 w-full touch-pan-y items-center text-sm transition-colors select-none hover:bg-muted/50",
        draggingDisabled
          ? "cursor-default"
          : "cursor-grab active:cursor-grabbing",
        isDragging && "bg-muted/40 opacity-40",
        isOver &&
          "bg-sky-50 ring-1 ring-sky-300 ring-inset dark:bg-sky-950/30 dark:ring-sky-700"
      )}
      role="treeitem"
    >
      <div className="group/name flex min-w-80 flex-[2] items-center self-stretch">
        {node.kind === "folder" ? (
          <CollapsibleTrigger asChild>
            <button
              className="flex h-full max-w-full cursor-pointer items-center gap-2 rounded-sm px-4 text-left focus-visible:ring-2"
              onMouseDown={stopDocumentDragActivation}
              onPointerDown={stopDocumentDragActivation}
              onTouchStart={stopDocumentDragActivation}
              style={{ marginLeft: depth * 24 }}
              type="button"
            >
              {name}
            </button>
          </CollapsibleTrigger>
        ) : (
          <Link
            className="flex h-full max-w-full cursor-pointer items-center gap-2 rounded-sm px-4 text-left focus-visible:ring-2"
            onClick={(event) => isDragging && event.preventDefault()}
            onMouseDown={stopDocumentDragActivation}
            onPointerDown={stopDocumentDragActivation}
            onTouchStart={stopDocumentDragActivation}
            style={{ marginLeft: depth * 24 }}
            target="_blank"
            to={getClientDocumentPath(node.id, node.documentType)}
          >
            {name}
          </Link>
        )}
      </div>
      <div
        className="flex min-w-36 flex-1 cursor-default items-center self-stretch px-4 text-muted-foreground"
        onMouseDown={stopDocumentDragActivation}
        onPointerDown={stopDocumentDragActivation}
        onTouchStart={stopDocumentDragActivation}
      >
        <DocumentContributors node={node} />
      </div>
      <div
        className="flex w-52 shrink-0 cursor-default items-center self-stretch px-4 text-muted-foreground"
        onMouseDown={stopDocumentDragActivation}
        onPointerDown={stopDocumentDragActivation}
        onTouchStart={stopDocumentDragActivation}
      >
        <span className="min-w-0 flex-1 truncate text-right">
          {formatDocumentModifiedTime(node.updatedAt)}
        </span>
      </div>
      <div
        className="flex w-12 shrink-0 cursor-default items-center justify-center self-stretch"
        onMouseDown={stopDocumentDragActivation}
        onPointerDown={stopDocumentDragActivation}
        onTouchStart={stopDocumentDragActivation}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={`操作${node.title}`}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {node.kind === "folder" && (
              <>
                <DropdownMenuItem
                  onSelect={() => onCreate("document", node.id, "document")}
                >
                  <FileText />
                  新建子文档
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => onCreate("document", node.id, "markdown")}
                >
                  <FileCode2 />
                  新建子 Markdown 文档
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onCreate("folder", node.id)}>
                  <FolderPlus />
                  新建子目录
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={() => onRename(node)}>
              <Pencil />
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => onDelete(node)}
            >
              <Trash2 />
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

function stopDocumentDragActivation(event: React.SyntheticEvent) {
  event.stopPropagation()
}

function DocumentContributors({ node }: { node: DocumentTreeNode }) {
  const maximumVisibleContributors = 5
  const visibleContributors = node.contributors.slice(
    0,
    maximumVisibleContributors
  )
  const hiddenCount = Math.max(
    node.contributorCount - visibleContributors.length,
    0
  )

  return (
    <div className="flex min-w-0 items-center -space-x-1.5">
      {visibleContributors.map((contributor) => {
        const displayName = contributor.nickname || contributor.name
        return (
          <Link
            aria-label={`查看协作人${displayName}`}
            className="group/contributor relative flex w-6 items-center overflow-hidden rounded-full bg-muted transition-[width] duration-150 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:border after:border-border hover:z-10 hover:w-18 focus-visible:z-10 focus-visible:w-18 focus-visible:ring-2"
            key={contributor.id}
            title={displayName}
            to={getDirectorySelectionPath({
              id: contributor.id,
              type: "user",
            })}
          >
            <Avatar className="size-6 bg-muted ring-1 ring-background">
              <AvatarImage alt={displayName} src={contributor.avatar} />
              <AvatarFallback className="text-[8px]">
                {getInitial(displayName)}
              </AvatarFallback>
            </Avatar>
            <span className="max-w-12 min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/contributor:opacity-100 group-focus-visible/contributor:opacity-100">
              {displayName}
            </span>
          </Link>
        )
      })}
      {hiddenCount > 0 && (
        <span
          className="relative flex size-6 items-center justify-center rounded-full bg-muted text-[8px] text-muted-foreground ring-1 ring-background"
          title={`另有 ${hiddenCount} 位协作人`}
        >
          +{hiddenCount}
        </span>
      )}
    </div>
  )
}

function DocumentDropPosition({
  depth,
  disabled,
  index,
  parentId,
}: {
  depth: number
  disabled: boolean
  index: number
  parentId: string | null
}) {
  const { isOver, setNodeRef } = useDroppable({
    data: { index, kind: "position", parentId } satisfies DocumentDropTarget,
    disabled,
    id: `position:${parentId ?? "root"}:${index}`,
  })
  return (
    <div className="relative z-10 h-0">
      <div
        ref={setNodeRef}
        className={cn(
          "absolute top-0 right-3 h-3 -translate-y-1/2",
          disabled && "pointer-events-none"
        )}
        style={{ left: depth * 24 + 12 }}
      >
        <div
          className={cn(
            "pointer-events-none absolute top-1/2 right-0 left-0 h-0.5 -translate-y-1/2 rounded-full",
            isOver && "bg-teal-500"
          )}
        />
      </div>
    </div>
  )
}

export function DocumentDragOverlay({ node }: { node: DocumentTreeNode }) {
  const NodeIcon =
    node.kind === "folder"
      ? Folder
      : node.documentType === "markdown"
        ? FileCode2
        : FileText
  return (
    <div className="flex w-80 cursor-grabbing items-center gap-2 rounded-md border border-border/80 bg-background/95 p-2 shadow-xl ring-1 ring-black/5 backdrop-blur-sm dark:ring-white/10">
      <NodeIcon
        className={cn(
          "mr-1 size-5 shrink-0",
          node.kind === "folder"
            ? "text-amber-600 dark:text-amber-300"
            : "text-sky-600 dark:text-sky-300"
        )}
      />
      <div className="truncate text-sm font-medium">{node.title}</div>
    </div>
  )
}

function getInitial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?"
}
