import type { AuthUser } from '../hosts/auth/types.js'
import { withSource, type UploadInput } from './attachments.js'
import type { Call, Options } from './common/types.js'

export function accountAPI(call: Call) {
  return {
    getMe: (o?: Options) => call<AuthUser>('account.me', {}, o),
    updateProfile: (input: { nickname?: string; avatar?: string }, o?: Options) =>
      call<AuthUser>('account.update', input, o),
    uploadAvatar: (input: UploadInput, o?: Options) =>
      withSource(input, (args) => call<AuthUser>('account.avatar', args, o)),
  }
}
