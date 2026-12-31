import * as React from "react"
import { Loader2 } from "@/components/icons"
import { useParams } from "react-router"
import { ClientDocumentTitle } from "@/components/client-document-title"
import { ExternalDocumentSession } from "@/components/documents/external-document-session"
import { DocumentWorkspaceSidebar } from "@/components/documents/document-workspace-sidebar"
import { ClientDataRequestError } from "@/lib/client-api/core"
import {
  getClientDocument,
  type ClientDocument,
  type ClientDocumentType,
} from "@/lib/document-data-api"
import {
  getClientProject,
  type ClientProjectDetail,
} from "@/lib/project-data-api"

type LoadedDocumentState = {
  document: ClientDocument
  documentId: string
  project: ClientProjectDetail | null
}

export function DocumentPage() {
  const { documentId, documentType } = useParams<{
    documentId: string
    documentType: string
  }>()
  const [error, setError] = React.useState<{
    documentId: string
    message: string
  } | null>(null)
  const [loaded, setLoaded] = React.useState<LoadedDocumentState | null>(null)
  const requestedDocumentId = documentId ?? ""
  const requestedDocumentType: ClientDocumentType | null = [
    "document",
    "markdown",
    "spreadsheet",
    "presentation",
    "pdf",
    "diagram",
  ].includes(documentType ?? "")
    ? (documentType as ClientDocumentType)
    : null

  React.useEffect(() => {
    if (!requestedDocumentId || !requestedDocumentType) return
    let cancelled = false
    void getClientDocument(requestedDocumentId)
      .then(async (nextDocument) => {
        if (
          nextDocument.kind !== "document" ||
          nextDocument.documentType !== requestedDocumentType
        ) {
          throw new Error("该节点不是可编辑文档")
        }
        const [nextProject] = await Promise.all([
          nextDocument.sharedOnly
            ? Promise.resolve(null)
            : getClientProject(nextDocument.projectId),
        ])
        if (!cancelled) {
          setLoaded({
            document: nextDocument,
            documentId: requestedDocumentId,
            project: nextProject,
          })
          setError(null)
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError({
            documentId: requestedDocumentId,
            message:
              loadError instanceof ClientDataRequestError &&
              loadError.status === 404
                ? "文档不存在或当前账号无权访问，请联系分享者确认分享仍然有效。"
                : loadError instanceof Error
                  ? loadError.message
                  : "加载文档失败",
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [requestedDocumentId, requestedDocumentType])

  if (!requestedDocumentId) return <DocumentNotFound message="文档 ID 不存在" />
  if (!requestedDocumentType)
    return <DocumentNotFound message="不支持该文档类型" />
  const currentError =
    error?.documentId === requestedDocumentId ? error.message : null
  if (!loaded && currentError)
    return <DocumentNotFound message={currentError} />
  if (!loaded) return <DocumentLoading />
  if (!loaded.document.documentType)
    return <DocumentNotFound message="该节点不是可编辑文档" />

  return (
    <DocumentWorkspace
      contentError={currentError}
      documentId={loaded.document.id}
      initialTitle={loaded.document.title}
      key={loaded.document.projectId}
      loading={
        (loaded.documentId !== requestedDocumentId ||
          loaded.document.documentType !== requestedDocumentType) &&
        !currentError
      }
      sharedOnly={loaded.document.sharedOnly ?? false}
      projectAvatar={loaded.project?.avatar ?? ""}
      projectId={loaded.document.projectId}
      projectIsPersonal={loaded.project?.isPersonal ?? false}
      projectName={loaded.project?.name ?? "共享文档"}
    />
  )
}

function DocumentWorkspace({
  sharedOnly,
  contentError,
  documentId,
  initialTitle,
  loading,
  projectAvatar,
  projectId,
  projectIsPersonal,
  projectName,
}: {
  sharedOnly: boolean
  contentError: string | null
  documentId: string
  initialTitle: string
  loading: boolean
  projectAvatar: string
  projectId: string
  projectIsPersonal: boolean
  projectName: string
}) {
  const leaveGuardRef = React.useRef<() => boolean>(() => true)
  const activeTitle = initialTitle
  const handleBeforeNavigate = React.useCallback(
    () => leaveGuardRef.current(),
    []
  )
  const handleLeaveGuardChange = React.useCallback(
    (guard: (() => boolean) | null) => {
      leaveGuardRef.current = guard ?? (() => true)
    },
    []
  )

  return (
    <main
      className={`relative flex h-svh min-w-0 overflow-hidden bg-background${sharedOnly ? "" : "pt-10 md:pt-0"}`}
    >
      {!sharedOnly && (
        <a
          className="absolute top-2 left-3 text-sm text-primary md:hidden"
          href={`/documents?project_id=${projectId}`}
          onClick={(event) => {
            if (!handleBeforeNavigate()) event.preventDefault()
          }}
        >
          文档目录
        </a>
      )}
      {!sharedOnly && (
        <div className="hidden md:contents">
          <DocumentWorkspaceSidebar
            activeDocumentId={documentId}
            activeTitle={activeTitle}
            onBeforeNavigate={handleBeforeNavigate}
            projectAvatar={projectAvatar}
            projectId={projectId}
            projectIsPersonal={projectIsPersonal}
            projectName={projectName}
          />
        </div>
      )}
      {contentError ? (
        <DocumentContentError message={contentError} />
      ) : loading ? (
        <DocumentContentLoading />
      ) : (
        <ExternalDocumentSession
          onLeaveGuardChange={handleLeaveGuardChange}
          documentId={documentId}
        />
      )}
    </main>
  )
}

function DocumentContentLoading() {
  return (
    <>
      <ClientDocumentTitle title="正在加载文档" disableMessageAlert />
      <section className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border bg-background text-sm text-muted-foreground shadow-xs">
        <Loader2 className="size-4 animate-spin" />
        正在加载文档
      </section>
    </>
  )
}

function DocumentContentError({ message }: { message: string }) {
  return (
    <>
      <ClientDocumentTitle title="无法打开文档" disableMessageAlert />
      <section className="flex min-w-0 flex-1 items-center justify-center rounded-xl border bg-background p-6 shadow-xs">
        <div className="max-w-sm text-center">
          <h1 className="text-lg font-semibold">无法打开文档</h1>
          <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        </div>
      </section>
    </>
  )
}

function DocumentLoading() {
  return (
    <main className="flex min-h-svh items-center justify-center gap-2 bg-muted/30 text-sm text-muted-foreground">
      <ClientDocumentTitle title="正在加载文档" disableMessageAlert />
      <Loader2 className="size-4 animate-spin" />
      正在加载文档
    </main>
  )
}

function DocumentNotFound({ message }: { message?: string }) {
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted/30 p-6">
      <ClientDocumentTitle title="无法打开文档" disableMessageAlert />
      <div className="max-w-sm rounded-lg border bg-background p-8 text-center shadow-xs">
        <h1 className="text-lg font-semibold">无法打开文档</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {message || "该文档不存在，或者当前账号无权访问。"}
        </p>
      </div>
    </main>
  )
}
