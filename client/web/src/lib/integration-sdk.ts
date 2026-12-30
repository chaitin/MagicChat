import { integrationNetwork } from '../../../integrations/hosts/integration-network'
import { applicationRequest, applicationResult } from '../../../integrations/hosts/application'
import { createIntegrations, type IntegrationClient } from '../../../integrations/typescript/integrations'
import { integrationWorkerHost } from '../../../integrations/hosts/integrations'
import type { IntegrationOperation } from '../../../integrations/hosts/common/protocol'

export async function createWebIntegrations(userId: string): Promise<IntegrationClient> {
  const serverUrl = window.location.origin
  // Cookies are host-owned. Recheck the immutable identity on either side of
  // every request, including when another tab changes its login.
  const verify = async (signal: AbortSignal) => {
    const response = await fetch('/api/client/me', { credentials: 'include', signal, redirect: 'error' })
    const value = await response.json()
    if (!response.ok || value.data?.user?.id !== userId)
      throw Object.assign(new Error('账号已变化，请重新登录'), { code: 'account_mismatch' })
  }
  return createIntegrations({
    serverId: serverUrl, serverUrl, userId,
    host: integrationWorkerHost((receive, fail) => {
      const worker = new Worker(new URL('../../../integrations/hosts/integration-web-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event) => receive(event.data)
      worker.onerror = fail
      worker.postMessage({ t: 'init', value: new URL('../../../integrations/dist/integrations.wasm', import.meta.url).href })
      return worker
    }, async (request: IntegrationOperation, signal) => {
      if (request.action !== 'chat') return integrationNetwork(request, signal)
      applicationRequest(request)
      await verify(signal)
      const response = await fetch('/api/client' + request.path, {
        method: request.method, credentials: 'include', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json' },
        body: request.body ? JSON.stringify(request.body) : undefined,
      })
      const raw = await response.text()
      if (!response.ok) throw Object.assign(Error('network'), { code: response.status === 401 ? 'unauthorized' : 'network' })
      await verify(signal)
      return applicationResult(raw, request.raw)
    }),
  })
}
