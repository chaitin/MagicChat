import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { DocumentsPage } from "../../src/renderer/features/documents/documents-page"

window.workspaceOperations = []
const record = async (method, input) => {
  window.workspaceOperations.push({ method, ...input })
  return { ok: true, data: null }
}
window.desktop = {
  documents: {
    onOpenFailed: () => () => {},
    open: (input) => record("open", input),
    layout: (input) => record("layout", input),
  },
}
createRoot(document.getElementById("root")).render(
  createElement(DocumentsPage, { targetId: "overlay-test" }),
)
