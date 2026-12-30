import { createPinyinSearchText } from "@/lib/pinyin-search"
import { type ClientDocument } from "@/lib/document-data-api"
import { type UserLookup } from "@/features/profile/user-lookup"

export type DocumentTreeNode = ClientDocument & { children: DocumentTreeNode[] }

export type DocumentDropTarget =
  | { folderId: string; kind: "folder" }
  | { index: number; kind: "position"; parentId: string | null }

export async function ensureDocumentUsers(
  documents: ClientDocument[],
  ensureUsers: (userIds: string[]) => Promise<void>
) {
  const ids = new Set<string>()
  for (const document of documents) {
    ids.add(document.creator.id)
    ids.add(document.updatedBy.id)
    for (const contributor of document.contributors) ids.add(contributor.id)
  }
  await ensureUsers(Array.from(ids))
}

export function hydrateDocumentTreeUsers(
  tree: DocumentTreeNode[],
  usersById: UserLookup["usersById"]
): DocumentTreeNode[] {
  const hydrateUser = (user: ClientDocument["creator"]) => {
    const profile = usersById[user.id]
    return profile
      ? {
          avatar: profile.avatar,
          id: profile.id,
          name: profile.name,
          nickname: profile.nickname,
        }
      : user
  }
  return tree.map((document) => ({
    ...document,
    children: hydrateDocumentTreeUsers(document.children, usersById),
    contributors: document.contributors.map(hydrateUser),
    creator: hydrateUser(document.creator),
    updatedBy: hydrateUser(document.updatedBy),
  }))
}

export function buildDocumentTree(
  documents: ClientDocument[]
): DocumentTreeNode[] {
  const nodes = new Map<string, DocumentTreeNode>()
  for (const document of documents)
    nodes.set(document.id, { ...document, children: [] })
  const roots: DocumentTreeNode[] = []
  for (const document of documents) {
    const node = nodes.get(document.id)!
    const parent = document.parentId ? nodes.get(document.parentId) : undefined
    if (parent?.kind === "folder") parent.children.push(node)
    else roots.push(node)
  }
  const sort = (items: DocumentTreeNode[]) => {
    items.sort(
      (left, right) =>
        left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)
    )
    for (const item of items) sort(item.children)
  }
  sort(roots)
  return roots
}

export function parseDocumentDropTarget(
  value: unknown
): DocumentDropTarget | null {
  if (!value || typeof value !== "object" || !("kind" in value)) return null
  if (value.kind === "folder" && "folderId" in value)
    return { folderId: String(value.folderId), kind: "folder" }
  if (
    value.kind === "position" &&
    "index" in value &&
    typeof value.index === "number" &&
    "parentId" in value
  ) {
    return {
      index: value.index,
      kind: "position",
      parentId: value.parentId === null ? null : String(value.parentId),
    }
  }
  return null
}

export function moveDocumentNode(
  tree: DocumentTreeNode[],
  nodeId: string,
  target: DocumentDropTarget
): DocumentTreeNode[] {
  const location = findDocumentNodeLocation(tree, nodeId)
  if (!location) return tree
  const targetParentId =
    target.kind === "folder" ? target.folderId : target.parentId
  if (
    targetParentId === nodeId ||
    (targetParentId &&
      collectDocumentNodeIds(location.node).has(targetParentId))
  )
    return tree
  let targetIndex =
    target.kind === "folder"
      ? findDocumentNode(tree, target.folderId)?.children.length
      : target.index
  if (targetIndex === undefined) return tree
  if (location.parentId === targetParentId && location.index < targetIndex)
    targetIndex -= 1
  if (location.parentId === targetParentId && location.index === targetIndex)
    return tree
  const removal = removeDocumentNode(tree, nodeId)
  if (!removal.node) return tree
  const insertion = insertDocumentNode(
    removal.tree,
    targetParentId,
    targetIndex,
    removal.node
  )
  return insertion.inserted ? insertion.tree : tree
}

export function flattenLocations(
  tree: DocumentTreeNode[],
  parentId: string | null = null,
  result = new Map<string, { index: number; parentId: string | null }>()
) {
  tree.forEach((node, index) => {
    result.set(node.id, { index, parentId })
    flattenLocations(node.children, node.id, result)
  })
  return result
}

export function findDocumentNode(
  tree: DocumentTreeNode[],
  id: string
): DocumentTreeNode | null {
  for (const node of tree) {
    if (node.id === id) return node
    const child = findDocumentNode(node.children, id)
    if (child) return child
  }
  return null
}

function findDocumentNodeLocation(
  tree: DocumentTreeNode[],
  id: string,
  parentId: string | null = null
): { index: number; node: DocumentTreeNode; parentId: string | null } | null {
  for (const [index, node] of tree.entries()) {
    if (node.id === id) return { index, node, parentId }
    const child = findDocumentNodeLocation(node.children, id, node.id)
    if (child) return child
  }
  return null
}

export function collectFolderIds(tree: DocumentTreeNode[]): Set<string> {
  const ids = new Set<string>()
  for (const node of tree) {
    if (node.kind === "folder") ids.add(node.id)
    for (const id of collectFolderIds(node.children)) ids.add(id)
  }
  return ids
}

export function collectDocumentNodeIds(node: DocumentTreeNode): Set<string> {
  const ids = new Set([node.id])
  for (const child of node.children)
    for (const id of collectDocumentNodeIds(child)) ids.add(id)
  return ids
}

function removeDocumentNode(
  tree: DocumentTreeNode[],
  id: string
): { node: DocumentTreeNode | null; tree: DocumentTreeNode[] } {
  const index = tree.findIndex((node) => node.id === id)
  if (index >= 0)
    return {
      node: tree[index] ?? null,
      tree: [...tree.slice(0, index), ...tree.slice(index + 1)],
    }
  for (const [folderIndex, node] of tree.entries()) {
    const removal = removeDocumentNode(node.children, id)
    if (!removal.node) continue
    const next = [...tree]
    next[folderIndex] = { ...node, children: removal.tree }
    return { node: removal.node, tree: next }
  }
  return { node: null, tree }
}

function insertDocumentNode(
  tree: DocumentTreeNode[],
  parentId: string | null,
  index: number,
  node: DocumentTreeNode
): { inserted: boolean; tree: DocumentTreeNode[] } {
  if (parentId === null) {
    const safe = Math.max(0, Math.min(index, tree.length))
    return {
      inserted: true,
      tree: [...tree.slice(0, safe), node, ...tree.slice(safe)],
    }
  }
  return {
    inserted: tree.some(
      (item) => item.id === parentId || containsNode(item.children, parentId)
    ),
    tree: tree.map((item) => {
      if (item.id === parentId && item.kind === "folder") {
        const safe = Math.max(0, Math.min(index, item.children.length))
        return {
          ...item,
          children: [
            ...item.children.slice(0, safe),
            node,
            ...item.children.slice(safe),
          ],
        }
      }
      const nested = insertDocumentNode(item.children, parentId, index, node)
      return nested.inserted ? { ...item, children: nested.tree } : item
    }),
  }
}

function containsNode(tree: DocumentTreeNode[], id: string): boolean {
  return tree.some((node) => node.id === id || containsNode(node.children, id))
}

export function filterDocumentTree(
  tree: DocumentTreeNode[],
  keyword: string
): DocumentTreeNode[] {
  return tree.flatMap((node) => {
    const children = filterDocumentTree(node.children, keyword)
    const matches = createPinyinSearchText([
      node.title,
      node.creator.name,
      node.updatedBy.name,
      node.kind === "folder" ? "目录" : "文档",
    ]).includes(keyword)
    return matches || children.length ? [{ ...node, children }] : []
  })
}
