import type { Command, Options, JsonObject } from './common/types.js'
import { withSource, type UploadInput } from './attachments.js'

export type MemberRef = { type: 'user' | 'app'; id: string }
/** 服务端已受理。syncPending 表示本地尚待校准，不能重发管理命令。 */
export type GroupResult = { id: string; syncPending: boolean }
export function groupsAPI(call: Command) {
  const run = (op: string, groupId: string, args: JsonObject, o?: Options) =>
    call<GroupResult>('groups.' + op, { ...args, groupId }, o)
  return {
    join: (id: string, o?: Options) => run('join', id, {}, o),
    leave: (id: string, o?: Options) => run('leave', id, {}, o),
    dissolve: (id: string, o?: Options) => run('dissolve', id, {}, o),
    rename: (id: string, name: string, o?: Options) => run('rename', id, { value: name }, o),
    setAnnouncement: (id: string, announcement: string, o?: Options) =>
      run('announcement', id, { value: announcement }, o),
    setVisibility: (id: string, visibility: 'public' | 'private', o?: Options) =>
      run('visibility', id, { value: visibility }, o),
    setAvatar: (id: string, input: UploadInput, o?: Options) =>
      withSource(input, (args) => run('avatar', id, args, o)),
    addMembers: (id: string, members: MemberRef[], o?: Options) => run('add', id, { members }, o),
    removeMember: (id: string, member: MemberRef, o?: Options) => run('remove', id, { member }, o),
    setMemberRole: (id: string, member: MemberRef, role: 'admin' | 'member', o?: Options) =>
      run('role', id, { member, role }, o),
  }
}
