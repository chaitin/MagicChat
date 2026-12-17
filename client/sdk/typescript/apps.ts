import type { Command, Options } from './common/types.js'
import { withSource, type UploadInput } from './attachments.js'

export type AppVisibility = 'creator' | 'public' | 'restricted'
/** 创建者视角的在线快照，不是通讯录中的普通 App 资料。 */
export type ManagedApp = {
  id: string
  name: string
  description: string
  avatar: string
  visibility: AppVisibility
  userIds: string[]
  enabled: boolean
  connectionStatus: 'online' | 'offline' | 'disabled'
  createdAt: string
  updatedAt: string
}
export type AppCredentials = { app: ManagedApp; connectionSecret: string }
export type CreateAppInput = {
  name: string
  description?: string
  visibility?: AppVisibility
  userIds?: string[]
}
export type UpdateAppInput = Partial<CreateAppInput>
/** 远端已确认；syncPending 仅表示本地资料仍需校准，不能重放写请求。 */
export type AppChange = { app: ManagedApp; syncPending: boolean }
export function appsAPI(call: Command) {
  return {
    /** 含本人已停用的应用，不含连接密钥。 */
    listOwned: (o?: Options) => call<ManagedApp[]>('apps.listOwned', {}, o),
    get: (appId: string, o?: Options) => call<ManagedApp>('apps.get', { appId }, o),
    /** 仅在创建者明确查看接入凭据时调用；不要记录或持久化返回值。 */
    getCredentials: (appId: string, o?: Options) => call<AppCredentials>('apps.credentials', { appId }, o),
    create: (input: CreateAppInput, o?: Options) =>
      call<AppCredentials & AppChange>('apps.create', { input }, o),
    update: (appId: string, input: UpdateAppInput, o?: Options) =>
      call<AppChange>('apps.update', { appId, input }, o),
    setEnabled: (appId: string, enabled: boolean, o?: Options) =>
      call<AppChange>('apps.setEnabled', { appId, enabled }, o),
    uploadAvatar: (appId: string, input: UploadInput, o?: Options) =>
      withSource(input, (args) => call<AppChange>('apps.uploadAvatar', { ...args, appId }, o)),
    /** 立即使旧密钥失效。结果不确定时查询 getCredentials，不能直接重放。 */
    regenerateSecret: (appId: string, o?: Options) =>
      call<AppCredentials & AppChange>('apps.regenerateSecret', { appId }, o),
    delete: (appId: string, o?: Options) =>
      call<{ id: string; syncPending: boolean }>('apps.delete', { appId }, o),
  }
}
