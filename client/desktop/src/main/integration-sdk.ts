import { Worker } from "node:worker_threads"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { session, type Session } from "electron"
import { createIntegrations } from "../../../integrations/typescript/integrations"
import {
  integrationWorkerHost,
  type IntegrationTransport,
} from "../../../integrations/hosts/integrations"

let nativeIdentitySession: Session | undefined

function identityTransport() {
  if (!nativeIdentitySession) {
    // This partition has no renderer. Chromium adds Fetch Metadata even to
    // main-process fetches, while the bootstrap endpoint requires a native request.
    nativeIdentitySession = session.fromPartition(`integration-identity-${randomUUID()}`)
    nativeIdentitySession.webRequest.onBeforeSendHeaders((details, done) => {
      for (const name of Object.keys(details.requestHeaders)) {
        if (["origin", "sec-fetch-site"].includes(name.toLowerCase()))
          delete details.requestHeaders[name]
      }
      done({ requestHeaders: details.requestHeaders })
    })
  }
  return nativeIdentitySession
}

export function fetchOIDCBootstrap(serverUrl: string, options: RequestInit) {
  return identityTransport().fetch(`${serverUrl}/api/client/auth/oidc-bootstrap`, {
    ...options,
    method: "POST",
    credentials: "omit",
    redirect: "error",
  })
}

// Core has already pinned this URL to the current workspace issuer. Never use
// the authenticated chat transport (or forward its bearer) for this exchange.
export async function fetchDocumentCode(
  operation: Parameters<IntegrationTransport>[0],
  signal: AbortSignal,
) {
  const url = new URL(operation.url ?? "")
  const { code, view_transaction } = operation.body ?? {}
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.href !== url.origin + "/oidc/native-code" ||
    operation.method !== "POST" ||
    !operation.form ||
    typeof code !== "string" ||
    typeof view_transaction !== "string"
  )
    throw new Error("文档授权请求无效")
  const response = await identityTransport().fetch(url.href, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, view_transaction }).toString(),
  })
  if (!response.ok) throw new Error("文档登录失败，请重新连接")
  return response.json()
}

export function createDesktopIntegrations(
  target: { serverId: string; serverUrl: string; userId: string },
  request: IntegrationTransport,
) {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../integrations")
  return createIntegrations({
    ...target,
    host: integrationWorkerHost((receive, fail) => {
      const worker = new Worker(path.join(directory, "hosts/integration-node-worker.js"), {
        workerData: { wasm: path.join(directory, "integrations.wasm") },
        execArgv: [],
      })
      worker.on("message", receive)
      worker.on("error", fail)
      worker.on("exit", fail)
      return worker
    }, request),
  })
}
