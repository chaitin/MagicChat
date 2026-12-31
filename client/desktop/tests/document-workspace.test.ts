import assert from "node:assert/strict"
import test from "node:test"
import {
  documentWorkspaceEntry,
  documentWorkspacePath,
  isDocumentWorkspaceNavigation,
  parseDocumentLink,
} from "../../shared/document-workspace.ts"
const id = "12345678-1234-1234-1234-123456789abc"
test("shared document cards resolve every format to an internal document target", () => {
  for (const documentType of [
    "document",
    "markdown",
    "spreadsheet",
    "presentation",
    "pdf",
    "diagram",
  ]) {
    assert.deepEqual(parseDocumentLink(`/documents/${documentType}/${id}`), {
      documentType,
      documentId: id,
    })
  }
  for (const value of [
    "https://other.example/documents/document/" + id,
    "//other.example/documents/document/" + id,
    `/documents/html/${id}`,
    "/documents/document/../chat",
    `/documents/document/${id}?redirect=evil`,
    `/documents/document/${id}\n`,
    "javascript:alert(1)",
  ])
    assert.equal(parseDocumentLink(value), null)
})
test("document workspaces preserve the authenticated server and every document family", () => {
  for (const documentType of [
    "document",
    "markdown",
    "spreadsheet",
    "presentation",
    "pdf",
    "diagram",
  ]) {
    const result = new URL(
      documentWorkspaceEntry("https://chat.example", { documentId: id, documentType }),
    )
    assert.equal(result.origin, "https://chat.example")
    assert.equal(result.searchParams.get("path"), `/documents/${documentType}/${id}`)
    assert.equal(result.searchParams.has("token"), false)
  }
  assert.equal(documentWorkspacePath({ projectId: id }), `/documents?project_id=${id}`)
})
test("document navigation rejects other servers, executable URLs and path injection", () => {
  for (const value of [
    "https://other.example/documents",
    "https://chat.example/chat",
    "javascript:alert(1)",
    "https://user@chat.example/documents",
  ]) {
    assert.equal(isDocumentWorkspaceNavigation(value, "https://chat.example"), false)
  }
  assert.equal(
    isDocumentWorkspaceNavigation("https://chat.example/documents", "https://chat.example"),
    true,
  )
  assert.throws(() => documentWorkspacePath({ documentId: "../chat", documentType: "pdf" }))
  assert.throws(() => documentWorkspacePath({ documentId: id, documentType: "html" }))
})

test("external document cards retain integration identity and reject injected paths", () => {
  const document = { integrationId: "magicdoc", resourceId: "d1" }
  const path = "/documents/external/magicdoc/d1"
  assert.deepEqual(parseDocumentLink(path), document)
  assert.equal(documentWorkspacePath(document), path)
  assert.equal(
    new URL(documentWorkspaceEntry("https://chat.example", document)).searchParams.get("path"),
    path,
  )
  for (const bad of ["../chat", "d1?token=secret", "d1#x", "d1/other", "", "x".repeat(129)])
    assert.throws(() => documentWorkspacePath({ ...document, resourceId: bad }))
  for (const path of [
    "/documents/external/../d1",
    "/documents/external/%2fother/d1",
    "/documents/external/magicdoc/d1?token=x",
    "/documents/external/%00/d1",
  ])
    assert.equal(parseDocumentLink(path), null)
  assert.throws(() => documentWorkspacePath({ ...document, documentId: id }))
})
