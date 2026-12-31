import { integrationErrorMessage } from "../../../shared/integration-error"
import { useIntegrations } from "@/lib/integration-context"
import { useEffect, useState } from "react"
import { Link, useParams } from "react-router"
import { ClientDocumentTitle } from "@/components/client-document-title"
import { DocumentLoadingState } from "@/components/documents/document-loading-state"
import { Button } from "@/components/ui/button"

export function DocumentsPage() {
  const { integrationId, resourceId, documentType, documentId } = useParams()
  return (
    <DocumentLauncher
      key={JSON.stringify([
        integrationId,
        resourceId,
        documentType,
        documentId,
      ])}
      integrationId={integrationId}
      resourceId={resourceId}
      documentType={documentType}
      documentId={documentId}
    />
  )
}

function DocumentLauncher({
  integrationId,
  resourceId,
  documentType,
  documentId,
}: {
  integrationId?: string
  resourceId?: string
  documentType?: string
  documentId?: string
}) {
  const sdk = useIntegrations()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [url, setURL] = useState("")
  const [testCrossSiteLogin, setTestCrossSiteLogin] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    if (!sdk) return
    void sdk.documents
      .open({ integrationId, resourceId }, { signal: controller.signal })
      .then(({ workspace, url: destination }) => {
        if (controller.signal.aborted) return
        setURL(destination)
        setTestCrossSiteLogin(workspace.test_cross_site_login === true)
        const host = window as Window & {
          documentHost?: unknown
          ReactNativeWebView?: unknown
        }
        // A native container owns the list view. Browser resource routes are
        // opened by card links in their own tab; the module root stays embedded.
        if (
          resourceId ||
          documentId ||
          host.documentHost ||
          host.ReactNativeWebView
        )
          window.location.replace(destination)
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(integrationErrorMessage(reason, "打开文档失败"))
      })
    return () => controller.abort()
  }, [sdk, attempt, integrationId, resourceId, documentType, documentId])
  const mixedContent =
    window.location.protocol === "https:" && url.startsWith("http:")
  if (url && !resourceId && !documentId && !error && !mixedContent)
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ClientDocumentTitle title="文档" disableMessageAlert />
        <iframe
          title="文档工作台"
          src={url}
          className="min-h-0 w-full flex-1 border-0"
          sandbox={`allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads${testCrossSiteLogin ? " allow-storage-access-by-user-activation" : ""}`}
        />
      </main>
    )
  return (
    <main className="flex min-h-svh min-w-0 flex-1 flex-col items-center justify-center gap-5 bg-background p-6 text-center">
      <ClientDocumentTitle title="文档" disableMessageAlert />
      {error ? (
        <>
          <p
            role="alert"
            className="max-w-sm text-sm/relaxed break-words text-muted-foreground"
          >
            {error}
          </p>
          <Button
            onClick={() => {
              setError("")
              setURL("")
              setAttempt((value) => value + 1)
            }}
          >
            重试
          </Button>
        </>
      ) : (
        <>
          {!url || !mixedContent ? (
            <DocumentLoadingState
              label="正在打开 MagicDoc…"
              description="正在连接文档工作区，请稍候"
              className="flex-none"
            />
          ) : (
            <p role="status" className="max-w-sm text-sm text-muted-foreground">
              此文档服务需在新窗口打开
            </p>
          )}
          {url && (
            <Button asChild variant="outline">
              <a href={url} target="_blank" rel="noopener noreferrer">
                打开文档工作台
              </a>
            </Button>
          )}
        </>
      )}
      <Link to="/chat" className="text-sm text-muted-foreground">
        返回聊天
      </Link>
    </main>
  )
}
