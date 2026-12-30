import { prepareClient } from '../../typescript/client.js'
import type { Host } from '../../typescript/index.js'
import { normalizeTarget, type Target } from '../common/protocol.js'
import { webDrafts } from './drafts.js'

export async function createWebClient(input: Target, host: Host, online: boolean) {
  const target = normalizeTarget(input)
  const { client, draftRecovery, lifetime } = await prepareClient({ ...target, host, online })
  const drafts = webDrafts(target, client.drafts, draftRecovery)
  // 同步备份也适用于引擎异常退出；正常关闭还要等 Worker 真正确认。
  lifetime.addEventListener('abort', drafts.stop, { once: true })
  return { ...client, drafts: drafts.api }
}

export type WebClient = Awaited<ReturnType<typeof createWebClient>>
