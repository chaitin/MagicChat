import type { DocumentWorkspaceTarget } from "../../../../../shared/document-workspace"

export const openDocumentEvent = "magicchat:open-document"
export type OpenDocumentDetail = {
  targetId: string
  document: DocumentWorkspaceTarget
}

export function openDocument(targetId: string, document: DocumentWorkspaceTarget) {
  window.dispatchEvent(
    new CustomEvent<OpenDocumentDetail>(openDocumentEvent, {
      detail: { targetId, document },
    }),
  )
}
