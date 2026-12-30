import assert from "node:assert/strict"
import { test } from "node:test"
import type { SDKSession, DirectoryGroup } from "../src/adapters/sdk/contracts.ts"
import { buildDirectoryCategorySections } from "../src/features/contacts/contact-directory-model.ts"
import {
  applyMemberChange,
  changeGroupSetting,
  executeGroupAction,
  exitGroup,
  manageableRole,
  selectedUsers,
} from "../src/features/contacts/directory/directory-actions.ts"
import {
  canEditGroup,
  directoryContacts,
  hydrateDirectory,
  memberSections,
  updateGroup,
  watchProfile,
  type SDKProfile,
} from "../src/features/contacts/directory/directory-model.ts"

test("已加入但回查失败不重复入群，失权后的成功回执不再触发页面跳转", async () => {
  const action = { type: "join", name: "测试", groupId: "g" } as const
  let writes = 0, live = true
  const api = {
    contacts: { getGroup: async () => ({ id: "g", name: action.name, joined: false, visibility: "public" }) },
    groups: { join: async () => { writes++; return { id: "g", syncPending: true } } },
    conversations: { get: async (): Promise<unknown> => { throw Error("offline") } },
  }
  const source = api as unknown as Parameters<typeof executeGroupAction>[0]
  assert.deepEqual(await executeGroupAction(source, "self", action, () => live), { kind: "join", conversation: null })
  assert.equal(writes, 1)
  api.conversations.get = async () => { live = false; return { type: "group", id: "g", hidden: false } }
  assert.equal(await executeGroupAction(source, "self", action, () => live), null)
  assert.equal(writes, 2)
})

test("轻量通讯录隔离个人字段、区分所属应用和已加入的公开群", () => {
  const contacts = directoryContacts([
    { type: "user", id: "one", name: "甲", email: "unused", phone: "unused" },
    { type: "user", id: "pending", name: "", pending: true },
    { type: "group", id: "group", name: "研发", joined: true, visibility: "public", announcement: "unused" },
    { type: "app", id: "bot", name: "通知", creator_user_id: "one" },
  ])
  assert.equal(contacts.users.length, 1)
  assert.doesNotMatch(JSON.stringify(contacts), /unused/)
  for (const category of ["my-apps", "joined-groups", "public-groups"] as const) {
    const [section] = buildDirectoryCategorySections({ category, contacts, currentUserId: "one" })
    assert.equal(section.data[0].value.id, category === "my-apps" ? "bot" : "group")
  }
})

test("目录补全按 ID 核对可见性，旧快照、群成员和已撤权联系人不能补出联系方式", async () => {
  const contacts = directoryContacts([
    { type: "user", id: "a", name: "甲" },
    { type: "user", id: "b", name: "乙" },
  ])
  const request = new AbortController()
  const book = {
    async getUsers() {
      return [
        { id: "b", name: "乙", email: "private", inDirectory: false },
        { id: "a", name: "甲", email: "a@example.test", phone: "010", inDirectory: true },
        { id: "x", name: "丙", email: "private", inDirectory: true },
      ]
    },
  }
  const data = await hydrateDirectory(book, contacts, request.signal)
  assert.equal(data.users[0].phone, "010")
  assert.equal(data.users[0].email, "a@example.test")
  assert.doesNotMatch(JSON.stringify(data), /private/)
  const next = hydrateDirectory(book, contacts, request.signal)
  request.abort()
  assert.equal(await next, contacts)
})

function memberFixture() {
  const group: DirectoryGroup = {
    id: "g",
    name: "群",
    joined: true,
    visibility: "private",
    myRole: "admin",
    members: {
      user: { owner: ["owner"], admin: ["self"], member: ["other"] },
      app: { owner: [], admin: ["other"], member: ["00000000-0000-0000-0000-000000000001"] },
    },
  }
  const writes: unknown[] = []
  const record = async (...args: unknown[]) => {
    writes.push(args)
    return { id: group.id, syncPending: true }
  }
  const client = {
    contacts: {
      async getGroup() {
        return group
      },
    },
    groups: { addMembers: record, removeMember: record, setMemberRole: record },
  }
  const target = {
    groupId: "g",
    member: { id: "other", type: "user" },
    role: "member",
    name: "成员",
  } as const
  return { client, writes, group, target }
}

test("邀请排除本人、已存在用户和重复项；普通成员可邀请用户但不能管理角色", async () => {
  const { client, group, writes, target } = memberFixture()
  const ids = selectedUsers(["SELF", "other", "new", "NEW"], "self", [
    { type: "user", id: "other" },
    { type: "app", id: "new" },
  ])
  assert.deepEqual(ids, ["new"])
  group.myRole = "member"
  group.members!.user = { owner: ["owner"], admin: [], member: ["self", "other"] }
  assert.equal(manageableRole(group, "self", target.member), null)
  const result = await applyMemberChange(
    client,
    "self",
    { type: "invite", groupId: "g", userIds: ids },
    () => true,
  )
  assert.equal(result?.syncPending, true)
  await assert.rejects(
    applyMemberChange(client, "self", { type: "invite", groupId: "g", userIds: ["other"] }, () => true),
    /membership_changed/,
  )
  assert.deepEqual(writes, [["g", [{ type: "user", id: "new" }]]])
})

test("退群与解散不互换：确认后角色、群名、账号或页面变化一律停止，待同步不重放", async () => {
  const { group, client } = memberFixture()
  const writes: string[] = []
  const api = {
    contacts: client.contacts,
    groups: {
      async leave(id: string) {
        writes.push("leave")
        return { id, syncPending: true }
      },
      async dissolve(id: string) {
        writes.push("dissolve")
        return { id, syncPending: true }
      },
    },
  }
  const action = { type: "leave", name: group.name, myRole: "admin", groupId: "g" } as const
  await assert.rejects(
    exitGroup(api, "self", { ...action, type: "dissolve" }, () => true),
    /membership_changed/,
  )
  await assert.rejects(
    exitGroup(api, "self", { ...action, name: "名称已变更" }, () => true),
    /membership_changed/,
  )
  await assert.rejects(
    exitGroup(api, "other", action, () => true),
    /membership_changed/,
  )
  let active = true
  const pending = exitGroup(api, "self", action, () => active)
  active = false
  await pending
  assert.deepEqual(writes, [])
  assert.equal((await exitGroup(api, "self", action, () => true))?.syncPending, true)
  group.myRole = "owner"
  group.members!.user = { owner: ["self"], member: ["other"], admin: [] }
  await assert.rejects(
    exitGroup(api, "self", action, () => true),
    /membership_changed/,
  )
  await exitGroup(api, "self", { ...action, myRole: "owner", type: "dissolve" }, () => true)
  assert.deepEqual(writes, ["leave", "dissolve"])
})

test("群管理员仅可改头像，群主可改可见性，私有群和已加入群不能重复加入", async () => {
  const { client, group, writes } = memberFixture()
  const record = async (...args: unknown[]) => {
    writes.push(args)
    return { id: "g", syncPending: true }
  }
  const api = {
    contacts: client.contacts,
    groups: { join: record, setAvatar: record, setVisibility: record },
  }
  const target = { groupId: group.id, name: group.name }
  const avatar = { ...target, type: "avatar", source: "file:///cache/avatar.webp" } as const
  const publicGroup = { ...target, type: "visibility", value: "public" } as const
  const join = { ...target, type: "join" } as const
  const live = () => true
  await changeGroupSetting(api, "self", avatar, live)
  await assert.rejects(changeGroupSetting(api, "self", publicGroup, live), /membership_changed/)
  group.myRole = "owner"
  group.members!.user = { owner: ["self"], admin: [], member: ["other"] }
  await changeGroupSetting(api, "self", publicGroup, live)
  group.visibility = "public"
  await assert.rejects(changeGroupSetting(api, "self", publicGroup, live), /membership_changed/)
  await assert.rejects(changeGroupSetting(api, "self", join, live), /membership_changed/)
  group.joined = false
  group.visibility = "private"
  delete group.members
  delete group.myRole
  await assert.rejects(changeGroupSetting(api, "self", join, live), /membership_changed/)
  await assert.rejects(changeGroupSetting(api, "self", avatar, live), /membership_changed/)
  group.visibility = "public"
  let current = true
  const pending = changeGroupSetting(api, "self", join, () => current)
  current = false
  await pending
  assert.equal((await changeGroupSetting(api, "self", join, live))?.syncPending, true)
  assert.deepEqual(writes, [["g", { source: avatar.source }], ["g", "public"], ["g"]])
})

test("管理操作区分同 ID 应用和用户，不触碰群主、本人或内置助手", async () => {
  const { client, group, writes, target } = memberFixture()
  for (const id of ["owner", "self"]) assert.equal(manageableRole(group, "self", { type: "user", id }), null)
  assert.equal(
    manageableRole(group, "self", { type: "app", id: "00000000-0000-0000-0000-000000000001" }),
    null,
  )
  const app = { type: "app", id: "other" } as const
  await applyMemberChange(client, "self", { ...target, type: "promote" }, () => true)
  await applyMemberChange(
    client,
    "self",
    { ...target, member: app, type: "demote", role: "admin" },
    () => true,
  )
  await applyMemberChange(client, "self", { ...target, type: "remove" }, () => true)
  assert.deepEqual(writes, [
    ["g", target.member, "admin"],
    ["g", app, "member"],
    ["g", target.member],
  ])
})

test("确认期间角色变化、退出群组和离开页面都不能继续提交", async () => {
  const { client, group, writes, target } = memberFixture()
  const remove = { ...target, type: "remove" } as const
  let live = true
  const result = applyMemberChange(client, "self", remove, () => live)
  live = false
  assert.equal(await result, null)
  group.members!.user.member = []
  group.members!.user.admin.push("other")
  await assert.rejects(
    applyMemberChange(client, "self", remove, () => true),
    /membership_changed/,
  )
  group.joined = false
  await assert.rejects(
    applyMemberChange(client, "self", { ...remove, role: "admin" }, () => true),
    /membership_changed/,
  )
  assert.equal(writes.length, 0)
})

test("群成员以实体类型和 ID 区分；角色优先且支持按昵称和角色搜索", () => {
  const rows = [
    { id: "shared", type: "app", name: "助手", role: "member" },
    { id: "shared", type: "user", name: "张三", nickname: "小张", role: "admin" },
    { id: "boss", type: "user", name: "李四", role: "owner" },
  ] as const
  assert.deepEqual(
    memberSections([...rows], "")[0].data.map((row) => row.key),
    ["user:boss", "user:shared", "app:shared"],
  )
  for (const term of ["小张", "管理员"])
    assert.equal(memberSections([...rows], term)[0].data[0].key, "user:shared")
})

test("群权限变更立即撤回群内信息，错号与退订后回调不能恢复权限", async () => {
  let deliver!: (row: DirectoryGroup | null) => void
  const book = {
    watchGroup(_id: string, receive: typeof deliver) {
      deliver = receive
      return () => {}
    },
  } as SDKSession["client"]["contacts"]
  const seen: (SDKProfile | null)[] = []
  const stop = watchProfile(book, { id: "g", type: "group" }, (p) => seen.push(p), assert.fail)
  const group = {
    id: "g",
    name: "研发",
    joined: true,
    visibility: "public",
    myRole: "admin",
    announcement: "仅成员可见",
  } as const
  deliver(group)
  deliver({ ...group, joined: false })
  deliver({ ...group, id: "different" })
  stop()
  deliver(group)
  assert.equal(seen.length, 3)
  assert.equal(seen[2], null)
  assert.ok(canEditGroup(seen[0]!))
  assert.equal(seen[1]?.announcement, undefined)
  const calls: string[] = []
  const groups = {
    async rename(id: string, name: string) {
      calls.push(name)
      return { id, syncPending: true }
    },
    async setAnnouncement(id: string, text: string) {
      calls.push(text)
      return { id, syncPending: false }
    },
  }
  await assert.rejects(updateGroup(groups, seen[1]!, "name", "拒绝"), /forbidden/)
  await assert.rejects(updateGroup(groups, seen[0]!, "name", "字".repeat(51)), /invalid_value/)
  assert.equal(await updateGroup(groups, seen[0]!, "name", " 新群名 "), true)
  assert.equal(await updateGroup(groups, seen[0]!, "announcement", "  "), false)
  assert.deepEqual(calls, ["新群名", ""])
})
