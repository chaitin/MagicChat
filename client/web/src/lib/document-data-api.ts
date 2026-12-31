import { createClientMessageId } from "@/lib/message-id"
import { ClientDataRequestError } from "@/lib/client-data-api"

type DocumentDataFetch = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>

type SuccessEnvelope<T> = { data?: T; success?: boolean }
type ErrorEnvelope = {
  error?: { code?: string; message?: string }
  success?: boolean
}

type DocumentUserResponse = {
  avatar?: string
  id?: string
  name?: string
  nickname?: string
}

type DocumentResponse = {
  external_service?: boolean
  shared_only?: boolean
  file_type?: string
  original_file_type?: string
  content_engine?: string | null
  content_epoch?: number
  metadata_version?: number
  contributor_count?: number
  contributors?: DocumentUserResponse[]
  created_at?: string
  creator?: DocumentUserResponse
  document_type?: string | null
  id?: string
  kind?: string
  parent_id?: string | null
  project_id?: string
  schema_version?: number
  sort_order?: number
  title?: string
  updated_at?: string
  updated_by?: DocumentUserResponse
}

type DocumentListResponse = { documents?: DocumentResponse[] }
type DeleteDocumentResponse = {
  deleted_count?: number
  document_id?: string
}

export type ClientDocumentKind = "document" | "folder"
export type ClientDocumentType =
  "document" | "markdown" | "spreadsheet" | "presentation" | "pdf" | "diagram"

export type ClientDocumentUser = {
  avatar: string
  id: string
  name: string
  nickname: string
}

export type ClientDocument = {
  externalService?: boolean
  sharedOnly?: boolean
  fileType?: string
  originalFileType?: string
  contentEngine?: "yjs" | "magicdoc" | "external" | null
  contentEpoch?: number
  metadataVersion?: number
  contributorCount: number
  contributors: ClientDocumentUser[]
  createdAt: string
  creator: ClientDocumentUser
  documentType: ClientDocumentType | null
  id: string
  kind: ClientDocumentKind
  parentId: string | null
  projectId: string
  schemaVersion: number
  sortOrder: number
  title: string
  updatedAt: string
  updatedBy: ClientDocumentUser
}

export type CreateClientDocumentInput =
  | {
      documentType?: ClientDocumentType
      kind: "document"
      parentId?: string | null
      title: string
    }
  | {
      kind: "folder"
      parentId?: string | null
      title: string
    }

export type UpdateClientDocumentInput = {
  expectedVersion?: number
  parentId?: string | null
  sortOrder?: number
  title?: string
}

export type MoveClientDocumentInput = {
  index: number
  parentId: string | null
}

export async function listClientDocuments(
  projectId: string,
  fetcher: DocumentDataFetch = fetch
): Promise<ClientDocument[]> {
  const payload = await request<DocumentListResponse>(
    `/api/client/projects/${encodeURIComponent(projectId)}/documents`,
    { credentials: "include", method: "GET" },
    "加载文档列表失败",
    fetcher
  )
  if (!Array.isArray(payload.documents)) {
    throw new ClientDataRequestError("文档列表响应格式不正确")
  }
  return payload.documents.map(normalizeDocument)
}

export async function createClientDocument(
  projectId: string,
  input: CreateClientDocumentInput,
  fetcher: DocumentDataFetch = fetch
): Promise<ClientDocument> {
  return normalizeDocument(
    await request<DocumentResponse>(
      `/api/client/projects/${encodeURIComponent(projectId)}/documents`,
      jsonRequest("POST", {
        ...(input.kind === "document"
          ? { document_type: input.documentType ?? "document" }
          : {}),
        kind: input.kind,
        parent_id: input.parentId ?? null,
        title: input.title,
      }),
      "创建文档失败",
      fetcher
    )
  )
}

export async function getClientDocument(
  documentId: string,
  fetcher: DocumentDataFetch = fetch
): Promise<ClientDocument> {
  return normalizeDocument(
    await request<DocumentResponse>(
      `/api/client/documents/${encodeURIComponent(documentId)}`,
      { credentials: "include", method: "GET" },
      "加载文档失败",
      fetcher
    )
  )
}

export async function updateClientDocument(
  documentId: string,
  input: UpdateClientDocumentInput,
  fetcher: DocumentDataFetch = fetch
): Promise<ClientDocument> {
  const body: Record<string, unknown> = {}
  if (input.title !== undefined) body.title = input.title
  if (input.expectedVersion !== undefined)
    body.expected_version = input.expectedVersion
  if (input.parentId !== undefined) body.parent_id = input.parentId
  if (input.sortOrder !== undefined) body.sort_order = input.sortOrder
  return normalizeDocument(
    await request<DocumentResponse>(
      `/api/client/documents/${encodeURIComponent(documentId)}`,
      jsonRequest("PATCH", body),
      "更新文档失败",
      fetcher
    )
  )
}

export async function moveClientDocument(
  documentId: string,
  input: MoveClientDocumentInput,
  fetcher: DocumentDataFetch = fetch
): Promise<ClientDocument> {
  return normalizeDocument(
    await request<DocumentResponse>(
      `/api/client/documents/${encodeURIComponent(documentId)}/move`,
      jsonRequest("POST", {
        index: input.index,
        parent_id: input.parentId,
      }),
      "移动文档失败",
      fetcher
    )
  )
}

export async function deleteClientDocument(
  documentId: string,
  fetcher: DocumentDataFetch = fetch
): Promise<{ deletedCount: number; documentId: string }> {
  const data = await request<DeleteDocumentResponse>(
    `/api/client/documents/${encodeURIComponent(documentId)}`,
    { credentials: "include", method: "DELETE" },
    "删除文档失败",
    fetcher
  )
  if (
    typeof data.document_id !== "string" ||
    typeof data.deleted_count !== "number"
  ) {
    throw new ClientDataRequestError("删除文档响应格式不正确")
  }
  return { deletedCount: data.deleted_count, documentId: data.document_id }
}

function jsonRequest(method: "PATCH" | "POST", body: unknown): RequestInit {
  return {
    body: JSON.stringify(body),
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(method === "POST"
        ? { "Idempotency-Key": createClientMessageId() }
        : {}),
    },
    method,
  }
}

async function request<T>(
  path: string,
  init: RequestInit,
  fallbackMessage: string,
  fetcher: DocumentDataFetch
): Promise<T> {
  const response = await fetcher(path, init)
  const payload = await readJson<ErrorEnvelope | SuccessEnvelope<T>>(response)
  if (!response.ok || payload?.success === false) {
    const message = (payload as ErrorEnvelope | undefined)?.error?.message
    throw new ClientDataRequestError(message?.trim() || fallbackMessage, {
      code: (payload as ErrorEnvelope | undefined)?.error?.code,
      status: response.status,
    })
  }
  const data = (payload as SuccessEnvelope<T> | undefined)?.data
  if (!data)
    throw new ClientDataRequestError(`${fallbackMessage}：响应格式不正确`)
  return data
}

async function readJson<T>(response: Response): Promise<T | undefined> {
  try {
    return (await response.json()) as T
  } catch {
    return undefined
  }
}

export function getClientDocumentPath(
  documentId: string,
  documentType: ClientDocumentType | null
) {
  if (!documentType) throw new Error("文档类型不存在")
  return `/documents/${documentType}/${encodeURIComponent(documentId)}`
}

function normalizeDocument(value: DocumentResponse): ClientDocument {
  if (
    typeof value.id !== "string" ||
    typeof value.project_id !== "string" ||
    (value.kind !== "document" && value.kind !== "folder") ||
    typeof value.title !== "string" ||
    typeof value.sort_order !== "number" ||
    typeof value.schema_version !== "number" ||
    typeof value.created_at !== "string" ||
    typeof value.updated_at !== "string" ||
    (value.parent_id !== null &&
      value.parent_id !== undefined &&
      typeof value.parent_id !== "string") ||
    !value.creator ||
    !value.updated_by
  ) {
    throw new ClientDataRequestError("文档响应格式不正确")
  }
  const documentType: ClientDocumentType | null = [
    "document",
    "markdown",
    "spreadsheet",
    "presentation",
    "pdf",
    "diagram",
  ].includes(value.document_type ?? "")
    ? (value.document_type as ClientDocumentType)
    : null
  if (
    (value.kind === "document" && documentType === null) ||
    (value.kind === "folder" && value.document_type != null)
  ) {
    throw new ClientDataRequestError("文档类型响应格式不正确")
  }
  if (
    value.content_engine != null &&
    value.content_engine !== "yjs" &&
    value.content_engine !== "external" &&
    value.content_engine !== "magicdoc"
  )
    throw new ClientDataRequestError("文档引擎不受支持，请更新客户端")
  if (value.content_engine === "magicdoc" && documentType === "markdown")
    throw new ClientDataRequestError("文档引擎与类型不匹配")
  const creator = normalizeUser(value.creator)
  const updatedBy = normalizeUser(value.updated_by)
  const contributors = Array.isArray(value.contributors)
    ? value.contributors.map(normalizeUser)
    : uniqueUsers([creator, updatedBy])
  return {
    contentEngine:
      value.kind === "folder"
        ? null
        : value.content_engine === "external"
          ? "external"
          : value.content_engine === "magicdoc"
            ? "magicdoc"
            : "yjs",
    fileType:
      value.file_type ||
      (value.content_engine === "magicdoc" ? "docx" : undefined),
    originalFileType: value.original_file_type,
    ...(value.external_service ? { externalService: true } : {}),
    ...(value.shared_only ? { sharedOnly: true } : {}),
    contentEpoch: value.content_epoch ?? 1,
    metadataVersion: value.metadata_version ?? 1,
    contributorCount:
      typeof value.contributor_count === "number" &&
      Number.isInteger(value.contributor_count) &&
      value.contributor_count >= contributors.length
        ? value.contributor_count
        : contributors.length,
    contributors,
    createdAt: value.created_at,
    creator,
    documentType,
    id: value.id,
    kind: value.kind,
    parentId: value.parent_id ?? null,
    projectId: value.project_id,
    schemaVersion: value.schema_version,
    sortOrder: value.sort_order,
    title: value.title,
    updatedAt: value.updated_at,
    updatedBy,
  }
}

function uniqueUsers(users: ClientDocumentUser[]) {
  return Array.from(new Map(users.map((user) => [user.id, user])).values())
}

function normalizeUser(value: DocumentUserResponse): ClientDocumentUser {
  if (typeof value.id !== "string") {
    throw new ClientDataRequestError("文档用户响应格式不正确")
  }
  return {
    avatar: typeof value.avatar === "string" ? value.avatar : "",
    id: value.id,
    name: typeof value.name === "string" ? value.name : "",
    nickname: typeof value.nickname === "string" ? value.nickname : "",
  }
}
