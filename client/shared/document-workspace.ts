export type DocumentWorkspaceTarget = {
  projectId?: string;
  documentId?: string;
  documentType?: string;
  integrationId?: string;
  resourceId?: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DOCUMENT_TYPES = [
  "document",
  "markdown",
  "spreadsheet",
  "presentation",
  "pdf",
  "diagram",
] as const;
export function parseDocumentLink(
  value: string,
): DocumentWorkspaceTarget | null {
  const external =
    /^\/documents\/external\/([^/?#]+)\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(
      value,
    );
  if (external) {
    try {
      const integrationId = decodeURIComponent(external[1]);
      if (!validDocumentIntegrationID(integrationId)) return null;
      return { integrationId, resourceId: external[2] };
    } catch {
      return null;
    }
  }
  const match = /^\/documents\/([^/]+)\/([^/?#]+)$/.exec(value);
  if (
    !match ||
    match[0] !== value ||
    !uuid.test(match[2]) ||
    !DOCUMENT_TYPES.includes(match[1] as (typeof DOCUMENT_TYPES)[number])
  )
    return null;
  return { documentType: match[1], documentId: match[2].toLowerCase() };
}
export function documentWorkspacePath(input: DocumentWorkspaceTarget = {}) {
  if (input.integrationId !== undefined || input.resourceId !== undefined) {
    if (
      !validDocumentIntegrationID(input.integrationId) ||
      typeof input.resourceId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(input.resourceId) ||
      input.documentId !== undefined ||
      input.documentType !== undefined ||
      input.projectId !== undefined
    )
      throw new Error("文档地址无效");
    return `/documents/external/${encodeURIComponent(input.integrationId)}/${input.resourceId}`;
  }
  if (input.documentId !== undefined) {
    if (
      !uuid.test(input.documentId) ||
      !DOCUMENT_TYPES.includes(
        input.documentType as (typeof DOCUMENT_TYPES)[number],
      )
    )
      throw new Error("文档地址无效");
    return `/documents/${input.documentType}/${input.documentId}`;
  }
  if (input.projectId !== undefined && !uuid.test(input.projectId))
    throw new Error("项目地址无效");
  return `/documents${input.projectId ? `?project_id=${input.projectId}` : ""}`;
}
export function validDocumentIntegrationID(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 120 &&
    value !== "." &&
    value !== ".." &&
    !/[\s\x00-\x1f\x7f/\\?#]/.test(value)
  );
}
export function documentWorkspaceEntry(
  serverUrl: string,
  input: DocumentWorkspaceTarget = {},
) {
  const base = new URL(serverUrl.endsWith("/") ? serverUrl : `${serverUrl}/`);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error("服务器地址无效");
  const entry = new URL("api/client/auth/document-session", base);
  entry.searchParams.set("path", documentWorkspacePath(input));
  return entry.href;
}
export function isDocumentWorkspaceNavigation(raw: string, serverUrl: string) {
  try {
    const url = new URL(raw),
      server = new URL(serverUrl);
    const local = ["localhost", "127.0.0.1"].includes(server.hostname);
    return (
      !url.username &&
      !url.password &&
      (url.origin === server.origin ||
        (local &&
          url.protocol === "http:" &&
          url.hostname === server.hostname)) &&
      (/^\/documents(?:\/|$)/.test(url.pathname) ||
        /^\/projects\/[0-9a-f-]+\/documents$/.test(url.pathname) ||
        url.pathname === "/api/client/auth/document-session")
    );
  } catch {
    return false;
  }
}
