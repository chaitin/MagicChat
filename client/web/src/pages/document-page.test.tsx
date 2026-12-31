import { render, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router"
import { beforeEach, expect, it, vi } from "vitest"
import { DocumentPage } from "./document-page"
const mocks = vi.hoisted(() => ({
  document: vi.fn(),
  project: vi.fn(),
  session: vi.fn(),
}))
vi.mock("@/lib/document-data-api", () => ({
  getClientDocument: mocks.document,
}))
vi.mock("@/lib/project-data-api", () => ({ getClientProject: mocks.project }))
vi.mock("@/lib/magicdoc-api", () => ({ magicDocRequest: mocks.session }))
vi.mock("@/components/documents/document-workspace-sidebar", () => ({
  DocumentWorkspaceSidebar: () => <aside>项目文档目录</aside>,
}))
const doc = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  projectId: "project-a",
  kind: "document",
  documentType: "document",
  title: "文档",
  metadataVersion: 1,
}
function open(type = "document") {
  const router = createMemoryRouter(
    [
      {
        path: "/documents/:documentType/:documentId",
        element: <DocumentPage />,
      },
    ],
    { initialEntries: [`/documents/${type}/${doc.id}`] }
  )
  return render(<RouterProvider router={router} />)
}
beforeEach(() => {
  mocks.document.mockReset().mockResolvedValue(doc)
  mocks.project.mockReset().mockResolvedValue({ name: "项目" })
  mocks.session.mockReset().mockResolvedValue({
    document_id: doc.id,
    url: "https://docs.example/studio/?doc=remote",
    remote_key: "rich:remote",
    remote_auth: false,
  })
})
it.each([
  "document",
  "markdown",
  "spreadsheet",
  "presentation",
  "pdf",
  "diagram",
])("opens %s through the provider workspace", async (type) => {
  mocks.document.mockResolvedValue({
    ...doc,
    documentType: type,
    contentEngine: "external",
  })
  open(type)
  expect(await screen.findByTitle("MagicDoc 文档编辑器")).toHaveAttribute(
    "src",
    "https://docs.example/studio/?doc=remote"
  )
  expect(mocks.project).toHaveBeenCalledWith(doc.projectId)
  expect(mocks.session).toHaveBeenCalledWith(
    doc.id,
    "external-session",
    expect.any(AbortSignal),
    {}
  )
})
it.each(["yjs", "magicdoc", null])(
  "routes persisted %s source metadata to the provider",
  async (contentEngine) => {
    mocks.document.mockResolvedValue({ ...doc, contentEngine })
    open()
    expect(await screen.findByTitle("MagicDoc 文档编辑器")).toBeInTheDocument()
  }
)
it("opens a shared reference without private directory metadata", async () => {
  mocks.document.mockResolvedValue({
    id: doc.id,
    kind: "document",
    documentType: "document",
    sharedOnly: true,
  })
  open()
  expect(await screen.findByTitle("MagicDoc 文档编辑器")).toBeInTheDocument()
  expect(mocks.project).not.toHaveBeenCalled()
  expect(screen.queryByText("项目文档目录")).not.toBeInTheDocument()
})
it("rejects mismatched links before opening the provider", async () => {
  open("markdown")
  expect(await screen.findByText("该节点不是可编辑文档")).toBeInTheDocument()
  expect(mocks.session).not.toHaveBeenCalled()
})
it("removes the editor on unmount", async () => {
  const view = open()
  await screen.findByTitle("MagicDoc 文档编辑器")
  view.unmount()
  expect(screen.queryByTitle("MagicDoc 文档编辑器")).not.toBeInTheDocument()
})
