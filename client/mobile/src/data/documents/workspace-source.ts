import type { IntegrationClient } from "@/adapters/sdk/contracts";
import type { AuthenticatedTarget } from "@/core/server-target";
import type { DocumentWorkspaceTarget } from "../../../../shared/document-workspace";
import {
  documentLoginURL,
  type StandaloneDocuments,
} from "../../../../shared/standalone-documents";

export async function createDocumentWorkspaceSource(
  _target: AuthenticatedTarget,
  document: DocumentWorkspaceTarget = {},
  sdk: IntegrationClient,
  signedIn?: StandaloneDocuments,
) {
  const resolved = await sdk.documents.open({
    integrationId: document.integrationId,
    resourceId: document.resourceId,
  });
  const reuse =
    signedIn && JSON.stringify(signedIn) === JSON.stringify(resolved.workspace);
  return {
    editorOrigin: new URL(resolved.workspace.url).origin,
    workspace: resolved.workspace,
    destination: resolved.url,
    uri: reuse
      ? resolved.url
      : documentLoginURL(resolved.workspace, resolved.url),
    headers: {} as Record<string, string>,
  };
}
