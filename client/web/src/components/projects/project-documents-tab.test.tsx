import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { beforeEach, expect, it, vi } from "vitest"
import { ProjectDocumentsTab } from "./project-documents-tab"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  ensure: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/features/profile/user-lookup", () => ({
  useUserLookup: () => ({ ensureUsers: mocks.ensure, usersById: {} }),
}))
vi.mock("@/components/conversation/send-card-dialog", () => ({
  StandaloneCardDialog: () => null,
}))
vi.mock("@/lib/document-data-api", () => ({
  listClientDocuments: mocks.list,
  updateClientDocument: mocks.update,
  createClientDocument: vi.fn(),
  deleteClientDocument: vi.fn(),
  moveClientDocument: vi.fn(),
  getClientDocumentPath: (id: string) => `/documents/document/${id}`,
}))
beforeEach(() => {
  vi.clearAllMocks()
})
it.each([
  {
    engine: "external",
    type: "document",
    externalService: true,
    legacy: false,
  },
  {
    engine: "magicdoc",
    type: "spreadsheet",
    externalService: false,
    legacy: false,
  },
  { engine: "yjs", type: "document", externalService: false, legacy: true },
  { engine: "yjs", type: "markdown", externalService: false, legacy: true },
  { engine: "yjs", type: "document", externalService: true, legacy: false },
  { engine: null, type: "document", externalService: false, legacy: true },
])(
  "renames $engine/$type with externalService=$externalService through its authoritative title service",
  async ({ engine, type, externalService }) => {
    mocks.list.mockResolvedValue([
      {
        id: "doc-a",
        kind: "document",
        documentType: type,
        title: "Before",
        parentId: null,
        projectId: "project-a",
        sortOrder: 0,
        metadataVersion: 7,
        contentEngine: engine,
        externalService,
        contributors: [],
        contributorCount: 0,
        creator: { id: "user-a", name: "User" },
        updatedBy: { id: "user-a", name: "User" },
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ])
    mocks.update.mockResolvedValue({})
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <ProjectDocumentsTab projectId="project-a" />
      </MemoryRouter>
    )
    await user.click(await screen.findByRole("button", { name: "操作Before" }))
    await user.click(await screen.findByRole("menuitem", { name: "重命名" }))
    const title = await screen.findByLabelText("文档标题")
    await user.clear(title)
    await user.type(title, "After")
    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith("doc-a", {
        title: "After",
        expectedVersion: 7,
      })
    )
  }
)
