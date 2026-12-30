import {
  ACCOUNT_DATA_CHANNELS,
  type ContactTargetInput,
  type OpenContactConversationInput,
  type SaveClientAppInput,
  type UpdateClientAppInput,
  type UploadClientAppAvatarInput,
} from "../../shared/account-data"
import type { IpcRegistrar } from "./register-account-data-ipc"

export interface ContactIpcOperations {
  refreshContacts(targetId: string): Promise<unknown>
  openContactConversation(input: OpenContactConversationInput): Promise<unknown>
  createClientApp(input: SaveClientAppInput): Promise<unknown>
  getClientApp(input: ContactTargetInput): Promise<unknown>
  updateClientApp(input: UpdateClientAppInput): Promise<unknown>
  deleteClientApp(input: ContactTargetInput): Promise<unknown>
  regenerateClientAppSecret(input: ContactTargetInput): Promise<unknown>
  selectClientAppAvatar(targetId: string): Promise<unknown>
  uploadClientAppAvatar(input: UploadClientAppAvatarInput): Promise<unknown>
}

export function registerContactIpc({
  handle,
  operations,
}: {
  handle: IpcRegistrar
  operations: ContactIpcOperations
}) {
  handle(ACCOUNT_DATA_CHANNELS.refreshContacts, (input) =>
    operations.refreshContacts(typeof input === "string" ? input : ""),
  )
  handle(ACCOUNT_DATA_CHANNELS.openContactConversation, (input) =>
    operations.openContactConversation(input as OpenContactConversationInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.createClientApp, (input) =>
    operations.createClientApp(input as SaveClientAppInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.getClientApp, (input) =>
    operations.getClientApp(input as ContactTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.updateClientApp, (input) =>
    operations.updateClientApp(input as UpdateClientAppInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.deleteClientApp, (input) =>
    operations.deleteClientApp(input as ContactTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.regenerateClientAppSecret, (input) =>
    operations.regenerateClientAppSecret(input as ContactTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.selectClientAppAvatar, (input) =>
    operations.selectClientAppAvatar(typeof input === "string" ? input : ""),
  )
  handle(ACCOUNT_DATA_CHANNELS.uploadClientAppAvatar, (input) =>
    operations.uploadClientAppAvatar(input as UploadClientAppAvatarInput),
  )
}
