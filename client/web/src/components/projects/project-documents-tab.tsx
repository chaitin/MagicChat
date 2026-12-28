import * as React from "react"
import { normalizePinyinSearchQuery } from "@/lib/pinyin-search"
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import { FileText } from "@/components/icons"
import { createPortal } from "react-dom"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  createClientDocument,
  deleteClientDocument,
  listClientDocuments,
  moveClientDocument,
  updateClientDocument,
  updateCollaborativeDocumentTitle,
} from "@/lib/document-data-api"
import { useUserLookup } from "@/features/profile/user-lookup"
import {
  type DocumentTreeNode,
  ensureDocumentUsers,
  hydrateDocumentTreeUsers,
  buildDocumentTree,
  parseDocumentDropTarget,
  moveDocumentNode,
  flattenLocations,
  findDocumentNode,
  collectFolderIds,
  collectDocumentNodeIds,
  filterDocumentTree,
} from "@/features/documents/tree/document-tree"
import {
  DocumentTree,
  DocumentDragOverlay,
} from "@/features/documents/tree/document-tree-view"
import {
  type EditDialogState,
  DocumentToolbar,
  DocumentEditDialog,
  DocumentLoadingState,
  DocumentErrorState,
} from "@/features/documents/tree/document-controls"

export function ProjectDocumentsTab({ projectId }: { projectId: string }) {
  const { ensureUsers, usersById } = useUserLookup()
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const [deleteNode, setDeleteNode] = React.useState<DocumentTreeNode | null>(
    null
  )
  const [storedDocumentTree, setDocumentTree] = React.useState<
    DocumentTreeNode[]
  >([])
  const documentTree = React.useMemo(
    () => hydrateDocumentTreeUsers(storedDocumentTree, usersById),
    [storedDocumentTree, usersById]
  )
  const [editDialog, setEditDialog] = React.useState<EditDialogState>(null)
  const [error, setError] = React.useState("")
  const [expandedFolderIds, setExpandedFolderIds] = React.useState<Set<string>>(
    () => new Set()
  )
  const [keyword, setKeyword] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [mutating, setMutating] = React.useState(false)
  const requestIdRef = React.useRef(0)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    })
  )

  const loadDocuments = React.useCallback(
    async (expandFolders = false) => {
      const requestId = ++requestIdRef.current
      try {
        const documents = await listClientDocuments(projectId)
        await ensureDocumentUsers(documents, ensureUsers)
        if (requestId !== requestIdRef.current) return
        const tree = buildDocumentTree(documents)
        setDocumentTree(tree)
        if (expandFolders) setExpandedFolderIds(collectFolderIds(tree))
        setError("")
      } catch (loadError) {
        if (requestId !== requestIdRef.current) return
        setError(
          loadError instanceof Error ? loadError.message : "加载文档列表失败"
        )
      } finally {
        if (requestId === requestIdRef.current) setLoading(false)
      }
    },
    [ensureUsers, projectId]
  )

  React.useEffect(() => {
    const requestId = ++requestIdRef.current
    void listClientDocuments(projectId)
      .then(async (documents) => {
        await ensureDocumentUsers(documents, ensureUsers)
        return documents
      })
      .then((documents) => {
        if (requestId === requestIdRef.current) {
          const tree = buildDocumentTree(documents)
          setDocumentTree(tree)
          setExpandedFolderIds(collectFolderIds(tree))
          setError("")
        }
      })
      .catch((loadError) => {
        if (requestId === requestIdRef.current) {
          setError(
            loadError instanceof Error ? loadError.message : "加载文档列表失败"
          )
        }
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setLoading(false)
      })
    return () => {
      requestIdRef.current += 1
    }
  }, [ensureUsers, projectId])

  const normalizedKeyword = normalizePinyinSearchQuery(keyword)
  const searching = normalizedKeyword.length > 0
  const visibleTree = searching
    ? filterDocumentTree(documentTree, normalizedKeyword)
    : documentTree
  const activeNode = activeId ? findDocumentNode(documentTree, activeId) : null
  const blockedParentIds = activeNode
    ? collectDocumentNodeIds(activeNode)
    : new Set<string>()

  async function handleEditSubmit(title: string) {
    if (!editDialog) return
    setMutating(true)
    try {
      if (editDialog.mode === "create") {
        const created = await createClientDocument(
          projectId,
          editDialog.kind === "document"
            ? {
                documentType: editDialog.documentType ?? "document",
                kind: "document",
                parentId: editDialog.parentId,
                title,
              }
            : { kind: "folder", parentId: editDialog.parentId, title }
        )
        if (editDialog.parentId) {
          setExpandedFolderIds((current) =>
            new Set(current).add(editDialog.parentId as string)
          )
        }
        toast.success(created.kind === "folder" ? "目录已创建" : "文档已创建")
      } else {
        if (editDialog.node.kind === "document") {
          await updateCollaborativeDocumentTitle(editDialog.node.id, title)
        } else {
          await updateClientDocument(editDialog.node.id, { title })
        }
        toast.success("名称已更新")
      }
      setEditDialog(null)
      await loadDocuments()
    } catch (mutationError) {
      toast.error(
        mutationError instanceof Error ? mutationError.message : "操作失败"
      )
    } finally {
      setMutating(false)
    }
  }

  async function handleDelete() {
    if (!deleteNode) return
    setMutating(true)
    try {
      const result = await deleteClientDocument(deleteNode.id)
      toast.success(
        result.deletedCount > 1
          ? `已删除 ${result.deletedCount} 个节点`
          : deleteNode.kind === "folder"
            ? "目录已删除"
            : "文档已删除"
      )
      setDeleteNode(null)
      await loadDocuments()
    } catch (mutationError) {
      toast.error(
        mutationError instanceof Error ? mutationError.message : "删除失败"
      )
    } finally {
      setMutating(false)
    }
  }

  function handleDragEnd(event: DragEndEvent) {
    const target = parseDocumentDropTarget(event.over?.data.current)
    const draggedId = String(event.active.id)
    setActiveId(null)
    if (!target || mutating) return

    const nextTree = moveDocumentNode(documentTree, draggedId, target)
    if (nextTree === documentTree) return
    setDocumentTree(nextTree)
    if (target.kind === "folder") {
      setExpandedFolderIds((current) => new Set(current).add(target.folderId))
    }
    setMutating(true)
    const location = flattenLocations(nextTree).get(draggedId)
    if (!location) {
      setDocumentTree(documentTree)
      return
    }
    void moveClientDocument(draggedId, {
      index: location.index,
      parentId: location.parentId,
    })
      .then(() => toast.success("文档位置已更新"))
      .catch(async (mutationError) => {
        toast.error(
          mutationError instanceof Error
            ? mutationError.message
            : "移动文档失败"
        )
        await loadDocuments()
      })
      .finally(() => setMutating(false))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/10">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 p-4">
        <DocumentToolbar
          disabled={mutating}
          keyword={keyword}
          onCreate={(kind, documentType) =>
            setEditDialog({
              documentType,
              kind,
              mode: "create",
              parentId: null,
            })
          }
          onKeywordChange={setKeyword}
        />
        <DndContext
          collisionDetection={pointerWithin}
          onDragCancel={() => setActiveId(null)}
          onDragEnd={handleDragEnd}
          onDragStart={(event) => setActiveId(String(event.active.id))}
          sensors={sensors}
        >
          {loading ? (
            <DocumentLoadingState />
          ) : !error && visibleTree.length === 0 ? (
            <Empty className="min-h-0 flex-1 border bg-muted p-8 shadow-xs">
              <EmptyMedia variant="icon">
                <FileText />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>
                  {searching ? "没有匹配的文档" : "还没有文档"}
                </EmptyTitle>
                <EmptyDescription>
                  {searching
                    ? "尝试使用其他关键词进行搜索"
                    : "创建一个文档开始使用"}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-background py-4 shadow-xs">
              <div className="min-w-240">
                {error ? (
                  <DocumentErrorState
                    error={error}
                    onRetry={() => void loadDocuments(true)}
                  />
                ) : (
                  <div role="tree">
                    <DocumentTree
                      activeId={activeId}
                      blockedParentIds={blockedParentIds}
                      depth={0}
                      draggingDisabled={searching || mutating}
                      expandedFolderIds={expandedFolderIds}
                      items={visibleTree}
                      onCreate={(kind, parentId, documentType) =>
                        setEditDialog({
                          documentType,
                          kind,
                          mode: "create",
                          parentId,
                        })
                      }
                      onDelete={setDeleteNode}
                      onFolderOpenChange={(folderId, open) =>
                        setExpandedFolderIds((current) => {
                          const next = new Set(current)
                          if (open) next.add(folderId)
                          else next.delete(folderId)
                          return next
                        })
                      }
                      onRename={(node) =>
                        setEditDialog({ mode: "rename", node })
                      }
                      parentId={null}
                      searching={searching}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
          {typeof document !== "undefined" &&
            createPortal(
              <DragOverlay dropAnimation={null}>
                {activeNode && <DocumentDragOverlay node={activeNode} />}
              </DragOverlay>,
              document.body
            )}
        </DndContext>
      </div>
      {editDialog && (
        <DocumentEditDialog
          disabled={mutating}
          key={
            editDialog.mode === "rename"
              ? `rename:${editDialog.node.id}`
              : `create:${editDialog.kind}:${editDialog.documentType ?? "none"}:${editDialog.parentId ?? "root"}`
          }
          onOpenChange={(open) => !open && setEditDialog(null)}
          onSubmit={handleEditSubmit}
          state={editDialog}
        />
      )}
      <AlertDialog
        onOpenChange={(open) => !open && setDeleteNode(null)}
        open={deleteNode !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              删除{deleteNode?.kind === "folder" ? "目录" : "文档"}？
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteNode?.kind === "folder"
                ? "目录中的所有子目录和文档也会一起删除，此操作暂不支持恢复。"
                : "删除后将无法继续打开该文档，此操作暂不支持恢复。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutating}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={mutating}
              onClick={() => void handleDelete()}
            >
              {mutating ? "正在删除" : "删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
