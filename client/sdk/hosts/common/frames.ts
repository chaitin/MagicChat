import type { Statement } from './database.js'
import type { FileOperation } from './files.js'
import type { Request } from './protocol.js'
import type { Session } from '../auth/types.js'
import type { Event } from '../../typescript/common/events.js'
import type { Priority, JsonObject, ErrorExecution } from '../../typescript/common/types.js'

export type ClientCommand =
  | { t: 'call'; id: number; op: string; args: JsonObject; priority?: Priority }
  | { t: 'cancel'; id: number }
export type Reply = { t: 'reply'; id: number; value?: unknown; error?: string; execution?: ErrorExecution }
export type ClientOutput = Reply | ({ t: 'event' } & Event) | { t: 'fatal'; error: string }
export type WorkerOutput =
  | ClientOutput
  | { t: 'ready'; value?: { closeAck?: boolean } }
  | { t: 'closed'; error?: string }
  | { t: 'session'; id: number; value: Session | null }

interface Operations {
  meeting_media: { op: string; args: unknown; epoch: number }
  integration: import('./protocol.js').IntegrationOperation
  init: {
    version: number
    schema: string
    attachments: string
    contacts: string
    p0: string
    avatars: string
    stickers: string
    stickerVariants: string
  }
  db: { statements: Statement[]; write: boolean }
  files: FileOperation
  http: Request
  delay: number
  socket_send: string
  uuid: null
  connect: null
  disconnect: null
  forget_session: null
}
export type IOFrame = {
  [Op in keyof Operations]: {
    t: 'io'
    id: number
    op: Op
    args: Operations[Op]
  }
}[keyof Operations]
