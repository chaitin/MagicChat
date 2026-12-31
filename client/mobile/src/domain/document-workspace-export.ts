import {
  isDocumentWorkspaceNavigation,
  parseDocumentLink,
} from "../../../shared/document-workspace";

export type WorkspaceExportContext = {
  documentId: string;
  standalone?: boolean;
  documentType: "markdown" | "document";
};

export function parseWorkspaceExportContext(
  message: unknown,
  pageUrl: string,
  serverUrl: string,
): WorkspaceExportContext | null {
  if (!message || typeof message !== "object") return null;
  const value = message as Record<string, unknown>;
  if (
    value.type !== "document-download-context" ||
    !["markdown", "document"].includes(String(value.documentType))
  )
    return null;
  let source: URL, workspace: URL;
  try {
    source = new URL(pageUrl);
    workspace = new URL(
      typeof value.pageUrl === "string" ? value.pageUrl : pageUrl,
    );
  } catch {
    return null;
  }
  // Android WebMessageListener reports just the sending origin; iOS and
  // older Android bridges report the full page URL. Check both forms.
  if (
    source.origin !== workspace.origin ||
    (source.pathname !== "/" && source.pathname !== workspace.pathname) ||
    !isDocumentWorkspaceNavigation(workspace.href, serverUrl)
  )
    return null;
  const page = parseDocumentLink(workspace.pathname);
  if (
    !page ||
    page.documentType !== value.documentType ||
    typeof page.documentId !== "string" ||
    typeof value.documentId !== "string" ||
    page.documentId !== value.documentId.toLowerCase()
  )
    return null;
  return {
    documentId: page.documentId,
    documentType: value.documentType as "markdown" | "document",
  };
}

// Verify both the native sender and the currently displayed top-level page.
// Some Android versions supply only the sender origin.
export function parseStandaloneExportContext(
  raw: unknown,
  senderURL: string,
  currentURL: string,
  editorOrigin: string | null,
): WorkspaceExportContext | null {
  if (!editorOrigin || !raw || typeof raw !== "object") return null;
  const message = raw as Record<string, unknown>;
  if (
    message.standalone !== true ||
    !["markdown", "document"].includes(String(message.documentType))
  )
    return null;
  try {
    const sender = new URL(senderURL),
      current = new URL(currentURL),
      page = new URL(String(message.pageUrl));
    if (
      sender.origin !== editorOrigin ||
      current.origin !== editorOrigin ||
      page.href !== current.href ||
      (sender.pathname !== "/" && sender.href !== current.href) ||
      current.username ||
      current.password
    )
      return null;
    const id =
      /^\/studio\/docs\/([a-f0-9]{32})\/?$/.exec(page.pathname)?.[1] ??
      (page.pathname === "/studio/"
        ? (page.searchParams.get("doc") ?? page.searchParams.get("md"))
        : null);
    if (!id || !/^[a-f0-9]{32}$/.test(id) || message.documentId !== id)
      return null;
    if (
      page.pathname === "/studio/" &&
      page.searchParams.has("md") !== (message.documentType === "markdown")
    )
      return null;
    return {
      documentId: id,
      documentType: message.documentType as "markdown" | "document",
      standalone: true,
    };
  } catch {
    return null;
  }
}
