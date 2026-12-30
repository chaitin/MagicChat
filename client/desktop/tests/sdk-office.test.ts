import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import { createDirectory, type OfficeSession } from "../src/main/sdk/directory.ts"
import { createMediaStore } from "../src/main/sdk/media-store.ts"
import { createProjects, projectPort, taskFiles } from "../src/main/business/projects.ts"
import {
  projectRoute,
  projectTransport,
  type ProjectDispatch,
} from "../src/main/business/project-api.ts"
import { accountFailure } from "../src/main/sdk/owner.ts"
import { OFFICE, type OfficeBridge } from "../src/shared/sdk-office.ts"
import { installDirectory, type Accounts } from "../src/main/sdk/office-host.ts"
import {
  ACCOUNT_DATA_CHANNELS,
  type DesktopContactDirectory,
  type LocalSearchCategory,
  type LocalSearchResponse,
} from "../src/shared/account-data.ts"
import { ProjectTaskManager } from "../src/main/account/project-task-manager.ts"
import type { DesktopProjectTask, ProjectTaskActivity } from "../src/shared/account-data.ts"

const id = randomUUID(),
  user = randomUUID(),
  app = randomUUID(),
  targetId = "current"
function fixture() {
  const controller = new AbortController()
  let role = "member",
    secrets = 0,
    writes = 0
  const client = {
    contacts: {
      listUsers: async () => [],
      listApps: async () => [],
      listGroups: async () => [{ type: "group", id, name: "群聊", joined: true }],
      getGroup: async () => ({ id, joined: true, visibility: "private" }),
      listGroupMembers: async () => [{ type: "user", id: user, role, name: "成员" }],
    },
    apps: {
      listOwned: async () => [{ id: app, name: "管理应用", connectionSecret: "不可出现在目录中" }],
      getCredentials: async () => {
        secrets++
        return { app: { id: app }, connectionSecret: "合成样本" }
      },
    },
    groups: {
      rename: async () => {
        writes++
        return { id, syncPending: true }
      },
    },
  }
  const session = {
    client: client as unknown as OfficeSession["client"],
    serverUrl: "http://127.0.0.1",
    signal: controller.signal,
    check() {
      controller.signal.throwIfAborted()
    },
    userId: user,
  }
  const directory = createDirectory(session, {} as never)
  return {
    directory,
    session,
    controller,
    owner() {
      role = "owner"
    },
    counts: () => [secrets, writes],
  }
}

test("独立头像预览按通讯录身份授权，隔离聊天窗口，撤权和换号后释放", async () => {
  const { directory, session, controller } = fixture()
  const peer = randomUUID()
  session.client.contacts.listUsers = async () => [{ id: peer, name: "成员", type: "user" }]
  session.client.contacts.listApps = async () => [{ id: app, name: "应用", type: "app" }]
  assert.throws(() => directory.previewAvatar(peer, "user"), { code: "forbidden" })
  await directory.directory(false)
  assert.throws(() => directory.previewAvatar(peer, "app"), { code: "forbidden" })
  assert.throws(() => directory.previewAvatar("file:///private", "user"))
  const released: string[] = []
  session.client.avatars = {
    async acquire(kind: string, id: string, options: { refresh: boolean }) {
      assert.equal(options.refresh, true)
      assert.equal(kind, id === peer ? "user" : "app")
      return {
        contentType: "image/png",
        sizeBytes: 12,
        release: async () => {
          released.push(id)
        },
      }
    },
  } as unknown as OfficeSession["client"]["avatars"]
  const store = createMediaStore({} as never)
  const open = async (id: string, type: "user" | "app") => {
    const asset = directory.previewAvatar(id, type)
    const lease = await store.acquire(
      session.client,
      asset,
      {
        targetId,
        viewId: randomUUID(),
        requestId: randomUUID(),
        key: asset.item.key,
      },
      "preview",
    )
    assert.throws(() => store.lookup(lease.token, "chat"))
    assert.equal(store.lookup(lease.token, "preview"), lease)
    return lease
  }
  const person = await open(peer, "user")
  const application = await open(app, "app")
  session.client.contacts.listUsers = async () => []
  await directory.directory(false)
  assert.throws(() => store.lookup(person.token, "preview"))
  assert.equal(application.signal.aborted, false)
  controller.abort()
  assert.throws(() => store.lookup(application.token, "preview"))
  await store.close()
  assert.deepEqual(released, [peer, app])
})

function searchFixture() {
  const { session, controller } = fixture()
  let initialized = false,
    online = true,
    refreshes = 0,
    reads = 0,
    messages = 0
  const messageQueries: string[] = []
  let sync = async () => {}
  let notify!: Parameters<typeof session.client.subscribe>[0]
  Object.assign(session.client, {
    state: { current: () => ({ online }) },
    subscribe(fn: typeof notify) {
      notify = fn
      return () => {}
    },
  })
  Object.assign(session.client.contacts, {
    async listUsers({ keyword }: { keyword?: string } = {}) {
      reads++
      if (!initialized) throw { code: "directory_not_ready" }
      return keyword && !"甲 搜索用户".includes(keyword)
        ? []
        : [{ type: "user", id: user, name: "甲", nickname: "搜索用户" }]
    },
    async refresh() {
      refreshes++
      await sync()
      initialized = true
    },
  })
  let search!: (raw: unknown) => Promise<LocalSearchResponse>
  let directory!: (
    raw: Parameters<OfficeBridge["directory"]>[0],
  ) => Promise<DesktopContactDirectory>
  const owner = {
    workspace: () => session,
    reader: () => ({
      local: async (keyword: string) => {
        messages++
        messageQueries.push(keyword)
        return { items: [{ kind: "message", id: "message", summary: "本机消息" }], hasMore: false }
      },
    }),
  }
  installDirectory(
    owner as unknown as Accounts,
    () => null,
    (channel, operation) => {
      if (channel === ACCOUNT_DATA_CHANNELS.searchLocal) search = operation as typeof search
      if (channel === OFFICE.directory) directory = operation as typeof directory
    },
  )
  return {
    contacts: session.client.contacts,
    revokeMembers: () => notify({ name: "members.revoked", data: { groupId: id } }),
    directory: (refresh: boolean | "if-missing" = "if-missing") => directory({ targetId, refresh }),
    search: (category: LocalSearchCategory, query = "搜索") =>
      search({ targetId, category, query }),
    messageQueries,
    counts: () => ({ reads, refreshes, messages }),
    online: (value: boolean) => {
      online = value
    },
    sync: (run: () => Promise<void>) => {
      sync = run
    },
    leave: () => controller.abort(),
  }
}

test("首次进入通讯录遇到未加入的公开群，自动重读名单且只同步一次", async () => {
  const f = searchFixture()
  let groups = 0
  f.contacts.listGroups = async () => {
    if (++groups === 1) f.revokeMembers()
    return [{ type: "group", id, name: "公开群", visibility: "public", joined: false }]
  }
  const book = await f.directory(true)
  assert.equal(book.groups[0].name, "公开群")
  assert.equal(book.groups[0].joined, false)
  assert.equal(groups, 2)
  assert.deepEqual(f.counts(), { reads: 2, refreshes: 1, messages: 0 })
})

test("通讯录重读不恢复已移除的权限，连续变化时停止重试并丢弃过期结果", async () => {
  const { directory, session } = fixture()
  const ref = { id, type: "group" as const }
  await directory.directory(false)
  directory.assertVisible(ref)
  let reads = 0
  session.client.contacts.listGroups = async () => {
    if (++reads === 2) return []
    directory.invalidate(id)
    return [{ ...ref, name: "旧群", visibility: "private", joined: true }]
  }
  assert.deepEqual((await directory.directory(false)).groups, [])
  assert.throws(() => directory.assertVisible(ref), { code: "forbidden" })
  await assert.rejects(directory.directory(false), { code: "stale_response" })
  assert.equal(reads, 4)
  assert.throws(() => directory.assertVisible(ref), { code: "forbidden" })
})

test("冷启动打开资料卡才补齐通讯录，与并发搜索共享请求，后续离线复用", async () => {
  const f = searchFixture()
  await assert.rejects(f.directory(false), { code: "directory_not_ready" })
  assert.equal(f.counts().refreshes, 0)
  const [book, other, results] = await Promise.all([
    f.directory(),
    f.directory(),
    f.search("contacts"),
  ])
  assert.equal(book, other)
  assert.equal(book.users[0].nickname, "搜索用户")
  assert.equal(results.contacts.items[0].id, user)
  assert.equal(f.counts().refreshes, 1)
  f.online(false)
  assert.deepEqual(await f.directory(), book)
  assert.equal(f.counts().refreshes, 1)
})

test("资料卡离线不启动首次同步，联网可重试，退出账号后不交付迟到资料", async () => {
  const f = searchFixture()
  f.online(false)
  await assert.rejects(f.directory(), { code: "directory_not_ready" })
  assert.equal(f.counts().refreshes, 0)
  f.online(true)
  f.sync(async () => {
    throw { code: "forbidden" }
  })
  await assert.rejects(f.directory(), { code: "forbidden" })
  f.sync(async () => f.leave())
  await assert.rejects(f.directory(), { name: "AbortError" })
  assert.equal(f.counts().refreshes, 2)
})

test("冷启动首次搜索按需同步一次，切分类或断网后复用本地目录", async () => {
  const f = searchFixture()
  const [all, users] = await Promise.all([f.search("all"), f.search("contacts")])
  assert.equal(all.messages.items.length, 1)
  assert.equal(all.contacts.items[0].id, user)
  assert.equal(users.contacts.items[0].nickname, "搜索用户")
  f.online(false)
  assert.equal((await f.search("groups", "群")).groups.items[0].id, id)
  await f.search("apps")
  assert.equal(f.counts().refreshes, 1)
  assert.equal(f.counts().messages, 1)
})

test("桌面全局搜索：姓名、昵称、群名和应用名支持全拼、片段与首字母", async () => {
  const f = searchFixture()
  await f.directory()
  f.online(false)
  f.contacts.listUsers = async (q) =>
    q?.keyword ? [] : [{ id: user, type: "user", name: "张三", nickname: "小林" }]
  f.contacts.listGroups = async () => [
    { id, type: "group", name: "AI 研发群", visibility: "private", joined: true },
  ]
  f.contacts.listApps = async () => [
    { id: app, type: "app", name: "发布助手", description: "仅说明文字" },
  ]
  for (const [category, expected, terms] of [
    ["contacts", user, ["张三", "zhangsan", "ZHANG", "zs", "xiao lin", "XL"]],
    ["groups", id, ["研发", "AI", "yanfaqun", "ai yfq", "YFQ"]],
    ["apps", app, ["发布", "fabuzhushou", "zhushou", "FBZS"]],
  ] as const) {
    for (const term of terms) {
      const section = (await f.search(category, term))[category]
      assert.deepEqual(
        section.items.map((row) => row.id),
        [expected],
        term,
      )
    }
  }
  assert.equal((await f.search("apps", "jsmwz")).apps.items.length, 0)
  assert.equal(f.counts().refreshes, 1)
  assert.equal(f.counts().messages, 0)
})

test("联系人按邮箱和手机号片段本地匹配，搜索结果不额外暴露联系方式或名单外条目", async () => {
  const f = searchFixture()
  await f.directory()
  f.online(false)
  const person = { id: user, type: "user" as const, name: "张三", nickname: "小林" }
  const other = { id: randomUUID(), type: "user" as const, name: "李四" }
  const outsider = { ...person, id: randomUUID() }
  const email = "product.team@example.test",
    phone = "+8613800001234"
  let currentEmail = email
  const queries: string[] = []
  f.contacts.listUsers = async ({ keyword } = {}) => {
    if (!keyword) return [person, other]
    queries.push(keyword)
    return currentEmail.includes(keyword) || phone.includes(keyword) ? [person, outsider] : []
  }
  for (const query of [
    "PRODUCT.TEAM",
    "@example.test",
    email,
    "00001234",
    "138-0000-1234",
    "+86 (138) 0000 1234",
    "１３８００００１２３４",
  ]) {
    const { contacts } = await f.search("contacts", query)
    assert.deepEqual(
      contacts.items.map((row) => row.id),
      [user],
      query,
    )
    assert.equal(contacts.items[0].email, "")
    assert.equal(contacts.items[0].phone, "")
  }
  const all = await f.search("all", "138-0000-1234")
  assert.equal(all.contacts.items[0]?.id, user)
  assert.deepEqual(f.messageQueries, ["138-0000-1234"])
  currentEmail = "updated@example.test"
  assert.deepEqual((await f.search("contacts", "product.team")).contacts.items, [])
  assert.equal((await f.search("contacts", "updated@")).contacts.items[0]?.id, user)
  const count = queries.length
  await f.search("apps", "product.team")
  await f.search("groups", "product.team")
  await f.search("messages", "product.team")
  assert.equal(queries.length, count)
  assert.equal(f.counts().refreshes, 1)
})

test("应用描述支持中文和不区分大小写的片段，名称命中在前，改描述后旧词不再命中", async () => {
  const f = searchFixture()
  const direct = randomUUID()
  let description = "项目部署与 CI/CD 通知"
  f.contacts.listApps = async () => [
    { id: app, type: "app", name: "小助手", description },
    { id: direct, type: "app", name: "部署工具", description: "自动部署" },
  ]
  const all = await f.search("all", "部署")
  assert.deepEqual(
    all.apps.items.map((row) => row.id),
    [direct, app],
  )
  assert.equal((await f.search("apps", "ci/cd")).apps.items[0]?.id, app)
  description = "项目通知"
  assert.deepEqual((await f.search("apps", "CI/CD")).apps.items, [])
})

test("联系方式查询期间撤权或换号，拒绝返回旧目录的命中", async () => {
  for (const invalidate of ["revokeMembers", "leave"] as const) {
    const f = searchFixture()
    f.contacts.listUsers = async ({ keyword } = {}) => {
      if (keyword) f[invalidate]()
      return [{ id: user, type: "user", name: "张三" }]
    }
    await assert.rejects(
      f.search("contacts", "@example.test"),
      invalidate === "leave" ? { name: "AbortError" } : { code: "stale_response" },
    )
  }
})

test("综合搜索只对目录匹配拼音，聊天记录仍只接收原关键词", async () => {
  const f = searchFixture()
  f.contacts.listUsers = async (q) =>
    q?.keyword ? [] : [{ id: user, type: "user", name: "张三", nickname: "周四" }]
  f.contacts.listGroups = async () => [
    { id, type: "group", name: "知识群", visibility: "private", joined: true },
  ]
  f.contacts.listApps = async () => [{ id: app, type: "app", name: "助手" }]
  const all = await f.search("all", "zs")
  assert.deepEqual(
    all.contacts.items.map((row) => row.id),
    [user],
  )
  assert.equal(all.groups.items[0]?.id, id)
  assert.equal(all.apps.items[0]?.id, app)
  assert.deepEqual(f.messageQueries, ["zs"])
  const reads = f.counts().reads
  await f.search("messages", "zhang san")
  assert.deepEqual(f.messageQueries, ["zs", "zhang san"])
  assert.equal(f.counts().reads, reads)
})

test("目录搜索保留原文命中优先级，改名和移除后不再命中旧拼音", async () => {
  const f = searchFixture()
  const other = randomUUID()
  f.contacts.listUsers = async (q) =>
    q?.keyword
      ? []
      : [
          { id: user, type: "user", name: "张三" },
          { id: other, type: "user", name: "ZS" },
        ]
  const ids = async (query: string) =>
    (await f.search("contacts", query)).contacts.items.map((row) => row.id)
  assert.deepEqual(await ids("zs"), [other, user])
  f.contacts.listUsers = async (q) => (q?.keyword ? [] : [{ id: user, type: "user", name: "李四" }])
  assert.deepEqual(await ids("zs"), [])
  assert.deepEqual(await ids("ls"), [user])
  f.contacts.listUsers = async () => []
  assert.deepEqual(await ids("ls"), [])
})

test("大名单按当前可见范围分批匹配，截断前优先保留原文，撤权时旧匹配失效", async () => {
  const f = searchFixture()
  const users = Array.from({ length: 160 }, (_, i) => ({
    id: randomUUID(),
    type: "user" as const,
    name: "张三" + i,
  }))
  users.push({ id: user, type: "user", name: "ZS" })
  f.contacts.listUsers = async (q) => (q?.keyword ? [] : users)
  const pending = f.search("contacts", "zs")
  setImmediate(f.revokeMembers)
  await assert.rejects(pending, { code: "stale_response" })
  const { contacts } = await f.search("contacts", "zs")
  assert.equal(contacts.items.length, 40)
  assert.ok(contacts.hasMore)
  assert.equal(contacts.items[0].id, user)
})

test("仅搜消息不查通讯录；离线空目录和同步失败仍保留本地命中，恢复后可重试", async () => {
  const f = searchFixture()
  f.online(false)
  await f.search("messages")
  assert.deepEqual(f.counts(), { reads: 0, refreshes: 0, messages: 1 })
  const offline = await f.search("all")
  assert.equal(offline.messages.items[0].summary, "本机消息")
  assert.match(offline.directoryError ?? "", /联网|离线/)
  assert.deepEqual(offline.contacts.items, [])
  assert.equal(f.counts().refreshes, 0)
  await assert.rejects(f.search("contacts"), /通讯录/)
  f.online(true)
  f.sync(async () => {
    throw { code: "network", message: "私密传输详情" }
  })
  const partial = await f.search("all")
  assert.match(partial.directoryError ?? "", /网络/)
  assert.doesNotMatch(JSON.stringify(partial), /私密传输详情/)
  assert.equal(partial.messages.items.length, 1)
  f.sync(async () => {})
  const recovered = await f.search("all")
  assert.equal(recovered.directoryError, undefined)
  assert.equal(recovered.contacts.items.length, 1)
  assert.equal(f.counts().refreshes, 2)
})

test("本地通讯录已就绪但没有匹配时不触发刷新，也不将空结果当成失败", async () => {
  const f = searchFixture()
  await f.search("groups", "群")
  const empty = await f.search("apps", "无匹配")
  assert.deepEqual(empty.apps, { items: [], hasMore: false })
  assert.equal(empty.directoryError, undefined)
  assert.equal(f.counts().refreshes, 1)
  assert.equal(f.counts().messages, 0)
})

test("搜索同步中离开账号或收到认证与权限拒绝，不降级交付原账号结果", async () => {
  for (const code of ["unauthorized", "forbidden", "account_mismatch", "cancelled"]) {
    const f = searchFixture()
    f.sync(async () => {
      throw { code }
    })
    await assert.rejects(f.search("all"), { code })
    assert.equal(f.counts().messages, 0)
  }
  const late = searchFixture()
  late.sync(async () => late.leave())
  await assert.rejects(late.search("all"))
  assert.equal(late.counts().messages, 0)
  assert.match(accountFailure({ code: "directory_not_ready" }).message, /通讯录/)
})

test("复用群邀请面板仍须校验角色、重复项和通讯录授权，整批只提交一次", async () => {
  const { session, directory, owner } = fixture()
  const peer = randomUUID()
  Object.assign(session.client.contacts, {
    listUsers: async () => [{ type: "user", id: peer, name: "用户" }],
    listApps: async () => [{ type: "app", id: app, name: "应用" }],
  })
  const writes: unknown[] = []
  Object.assign(session.client.groups, {
    addMembers: async (groupId: string, members: unknown) => {
      writes.push([groupId, members])
      return { id: groupId, syncPending: false }
    },
  })
  await directory.directory(false)
  const member = { type: "user" as const, id: peer },
    application = { type: "app" as const, id: app }
  const edit = { targetId, id, action: "invite" as const, members: [member, application] }
  await assert.rejects(directory.editGroup(edit), { code: "forbidden" })
  owner()
  await assert.rejects(directory.editGroup({ ...edit, members: [member, member] }))
  await assert.rejects(directory.editGroup({ ...edit, members: [{ ...member, id: randomUUID() }] }))
  await directory.editGroup(edit)
  assert.deepEqual(writes, [[id, [member, application]]])
})
test("资料卡只能分享目录内实体至可写会话，移除后拒绝迟到的发送", async () => {
  const { directory, session } = fixture()
  const sent: unknown[] = []
  let hidden = true
  Object.assign(session.client, {
    conversations: { get: async () => ({ id, hidden, canSend: true }) },
    messages: { send: async (input: unknown) => sent.push(input) },
  })
  const input = { targetId, type: "group" as const, id, conversationId: id }
  await directory.directory(false)
  await assert.rejects(directory.shareContact(input))
  hidden = false
  await assert.rejects(directory.shareContact({ ...input, type: "user" }))
  await directory.shareContact(input)
  const late = directory.shareContact(input)
  directory.invalidate(id)
  await assert.rejects(late)
  assert.deepEqual(sent, [
    { conversationId: id, body: { type: "entity_card", entity_type: "group", entity_id: id } },
  ])
})
test("通讯录状态限于可见用户及应用，视图替换、撤权、换号后丢弃迟到回调", async () => {
  const { session, directory, controller } = fixture()
  const emit: ((online: boolean | null) => void)[] = [],
    events: (boolean | null)[] = []
  let stopped = 0
  Object.assign(session.client.contacts, {
    listUsers: async () => [{ type: "user", id: user, name: "成员" }],
    listApps: async () => [{ type: "app", id: app, name: "应用" }],
  })
  session.client.presence = {
    ...session.client.presence,
    watch(_type, _id, fn) {
      emit.push((online) => fn({ online }))
      return () => {
        stopped++
      }
    },
  }
  const member = { type: "user" as const, id: user },
    application = { type: "app" as const, id: app }
  const first = randomUUID(),
    next = randomUUID()
  function set(viewId: string, items: (typeof member | typeof application)[]) {
    directory.setPresence({ targetId, viewId, items }, (v) => events.push(v.online))
  }
  assert.throws(() => set(first, [member]))
  const book = await directory.directory(false)
  assert.equal(book.users[0].online, null)
  assert.throws(() => set(first, [{ ...member, id: app }]))
  assert.throws(() => set(first, Array(65).fill(member)))
  set(first, [member, member])
  set(first, [member, application])
  assert.equal(emit.length, 2)
  emit[0](true)
  emit[0](null)
  emit[1](false)
  set(next, [application])
  set(first, [])
  emit[0](false)
  emit[2](true)
  directory.invalidate()
  emit[2](false)
  await directory.directory(false)
  set(next, [member])
  controller.abort()
  emit[3](true)
  assert.equal(stopped, 4)
  assert.deepEqual(events, [true, null, false, true])
})
test("主进程校验最新群角色，撤权后原页面不能继续改群；已受理待同步不重放", async () => {
  const { directory, owner, counts } = fixture()
  await directory.directory(false)
  const perform = () => directory.editGroup({ targetId, id, action: "rename", value: "新名称" })
  await assert.rejects(perform(), { code: "forbidden" })
  owner()
  assert.equal((await perform()).syncPending, true)
  directory.invalidate(id)
  await assert.rejects(perform(), { code: "forbidden" })
  assert.deepEqual(counts(), [0, 1])
})
test("应用列表无密钥，非本人目标不得读取，换号后迟到的授权结果不可交付", async () => {
  const { directory, counts, controller } = fixture()
  assert.equal(JSON.stringify(await directory.owned()).includes("connectionSecret"), false)
  await assert.rejects(directory.secret({ targetId, id, rotate: false }), { code: "forbidden" })
  const reply = directory.secret({ targetId, id: app, rotate: false })
  controller.abort()
  await assert.rejects(reply)
  assert.deepEqual(counts(), [1, 0])
})
test("项目筛选保留重复标签、游标与中文关键字，查询值不能改变请求路径", async () => {
  const { session } = fixture()
  const requests: unknown[] = []
  const tasks = new ProjectTaskManager(
    projectPort(session, async (input) => {
      requests.push(projectRoute(input))
      return { tasks: [] }
    }),
  )
  await tasks.list({
    projectId: id,
    targetId,
    keyword: "开发&标签",
    labels: ["甲", "乙"],
    cursor: "next+1",
  })
  assert.deepEqual(requests, [
    {
      method: "GET",
      path: "/projects/" + id + "/tasks",
      query: [
        ["cursor", "next+1"],
        ["keyword", "开发&标签"],
        ["label", "甲"],
        ["label", "乙"],
      ],
      body: undefined,
    },
  ])
})
test("任务图片仅限本窗口上传和服务端正文中的图片引用，不能借评论添加其他任务的图片", () => {
  const first = taskFiles(),
    other = taskFiles(),
    image = randomUUID()
  const markdown = "![图片](attachment:" + image + ")"
  first.remember("[链接](attachment:" + image + ")")
  assert.throws(() => first.assert(image))
  first.uploaded(image)
  first.check(markdown)
  assert.throws(() => other.check(markdown))
  other.remember(markdown)
  other.assert(image)
})
test("项目封面只读当前列表分配的键，失败刷新不撤权，刷新换图与移除都拒绝迟到图片", async () => {
  const { session, directory, controller } = fixture()
  const source = () => "/avatars/projects/" + id + "/" + randomUUID() + ".webp"
  let avatar = source(),
    visible = true,
    invalid = false
  const dispatch = async () => ({
    projects: visible
      ? [{ id: invalid ? "bad" : id, name: "项目", avatar, is_personal: false }]
      : [],
  })
  const signals: AbortSignal[] = []
  const files: Array<(value: Buffer) => void> = []
  const service = createProjects(
    {
      session,
      directory,
      dispatch,
      readCover(server, projectId, url, signal) {
        assert.equal(server, session.serverUrl)
        assert.equal(projectId, id)
        assert.equal(url, avatar)
        signals.push(signal)
        return new Promise<Buffer>((resolve) => files.push(resolve))
      },
    },
    {} as never,
    () => {},
  )
  const input = (key: string) => ({ targetId, key, requestId: randomUUID() })
  const list = await service.list(),
    first = input(list.projects[0].coverKey!)
  assert.ok(!JSON.stringify(list).includes(avatar))
  await assert.rejects(service.projectCover(input(id)), { code: "forbidden" })
  const initial = service.projectCover(first)
  invalid = true
  await assert.rejects(service.list())
  invalid = false
  assert.equal(signals[0].aborted, false)
  files[0](Buffer.from("ok"))
  assert.equal(await initial, "data:image/webp;base64,b2s=")
  const late = service.projectCover(first)
  avatar = source()
  const next = input((await service.list()).projects[0].coverKey!)
  assert.notEqual(next.key, first.key)
  assert.ok(signals[1].aborted)
  files[1](Buffer.from("late"))
  await assert.rejects(late)
  await assert.rejects(service.projectCover(first), { code: "forbidden" })
  const loading = service.projectCover(next)
  service.cancelCover(input(next.key))
  assert.equal(signals[2].aborted, false)
  service.cancelCover(next)
  assert.ok(signals[2].aborted)
  files[2](Buffer.from("late"))
  await assert.rejects(loading)
  const removed = service.projectCover(input(next.key))
  visible = false
  await service.list()
  assert.ok(signals[3].aborted)
  files[3](Buffer.from("late"))
  await assert.rejects(removed)
  await assert.rejects(service.projectCover(next))
  visible = true
  const out = service.projectCover(input((await service.list()).projects[0].coverKey!))
  controller.abort()
  assert.ok(signals[4].aborted)
  files[4](Buffer.from("late"))
  await assert.rejects(out)
})
test("个人项目只使用本账号头像并归还句柄；普通项目缺图不签发键", async () => {
  const { session, directory } = fixture()
  const dispatch = async () => ({
    personal_project: { id, name: "个人项目", avatar: "不使用", is_personal: true },
    projects: [{ id: app, name: "团队", is_personal: false }],
  })
  let releases = 0
  session.client.avatars = {
    ...session.client.avatars,
    acquire: async (type, who) => {
      assert.equal(type, "user")
      assert.equal(who, session.userId)
      return {
        contentType: "image/png",
        sizeBytes: 2,
        release: async () => {
          releases++
        },
      } as never
    },
  }
  const service = createProjects(
    { session, directory, dispatch },
    { openStream: async () => ({ stream: Readable.from([Buffer.from("ok")]) }) } as never,
    () => {},
  )
  const list = await service.list()
  assert.equal(list.projects[0].coverKey, undefined)
  const req = { targetId, key: list.personalProject!.coverKey!, requestId: randomUUID() }
  assert.equal(await service.projectCover(req), "data:image/png;base64,b2s=")
  assert.equal(releases, 1)
  service.closeCovers()
  await assert.rejects(service.projectCover(req))
})
test("冷启动从卡片打开任务，先核验项目再取任务，迟到的结果不授予窗口权限", async () => {
  const { session, directory } = fixture()
  const taskId = randomUUID()
  const calls: string[] = []
  let visible = true,
    invalidate = true
  const verify = () => {
    if (!visible) throw Error("卡片已失效")
  }
  session.client.contacts.getUsers = async () => []
  const dispatch: ProjectDispatch = async ({ path }) => {
    calls.push(path)
    if (path === "/projects") return { projects: [{ id, name: "授权项目", is_personal: false }] }
    if (invalidate) visible = false
    return {
      id: taskId,
      project_id: id,
      creator: { id: user, name: "甲" },
      title: "任务",
      description: "",
      status: "todo",
      priority: 1,
      labels: [],
      created_at: "",
      updated_at: "",
    }
  }
  const service = createProjects({ session, directory, dispatch }, {} as never, () => {})
  await assert.rejects(service.prepareTaskCard(targetId, id, taskId, verify), /卡片已失效/)
  assert.deepEqual(calls, ["/projects", "/projects/" + id + "/tasks/" + taskId])
  assert.throws(() => service.allowed(id, taskId))
  visible = true
  invalidate = false
  await service.prepareTaskCard(targetId, id, taskId, verify)
  service.allowed(id, taskId)()
  await assert.rejects(service.prepareTaskCard(targetId, randomUUID(), taskId, verify), {
    code: "forbidden",
  })
})
test("只有完整、有效且未过期的项目刷新才撤权；重新授权不能恢复旧任务和姓名许可", async () => {
  const { session, directory } = fixture()
  const removed: string[] = []
  const lists: Array<() => Promise<Record<string, unknown>>> = []
  const service = createProjects(
    { session, directory, dispatch: () => lists.shift()!() },
    {} as never,
    (p) => removed.push(p),
  )
  const old = { projects: [{ id, name: "旧项目", is_personal: false }] }
  lists.push(async () => old)
  await service.list()
  const taskId = randomUUID()
  service.remember({ projectId: id, id: taskId, creator: { id: user } } as DesktopProjectTask)
  lists.push(async () => ({ projects: [{ id: "异常标识", name: "异常", is_personal: false }] }))
  await assert.rejects(service.list())
  service.allowed(id, taskId)
  assert.deepEqual(removed, [])
  let release!: (result: Record<string, unknown>) => void
  lists.push(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
    async () => ({ projects: [] }),
  )
  const late = service.list()
  await service.list()
  release(old)
  await assert.rejects(late, { code: "cancelled" })
  assert.deepEqual(removed, [id])
  assert.throws(() => service.known(id))
  lists.push(async () => old)
  await service.list()
  assert.throws(() => service.allowed(id, taskId))
  await assert.rejects(service.names([user]), { code: "forbidden" })
})
test("子资源或写入被拒时不误关项目；任务失效只撤单个任务；确认项目失权才清空项目", async () => {
  const { session, directory } = fixture(),
    taskId = randomUUID(),
    sibling = randomUUID()
  const removed: string[] = []
  let projectDenied = false,
    taskDenied = false,
    patchCount = 0
  const dispatch: ProjectDispatch = async ({ path, method }) => {
    if (path === "/projects") return { projects: [{ id, name: "项目", is_personal: false }] }
    if (path === "/projects/" + id) {
      if (projectDenied) throw { code: "forbidden" }
      return { id }
    }
    if (method === "PATCH") {
      patchCount++
      throw { code: "forbidden" }
    }
    if (taskDenied) throw { code: "not_found" }
    return { id: taskId, project_id: id }
  }
  const service = createProjects({ session, directory, dispatch }, {} as never, (p, t) =>
    removed.push(t ?? p),
  )
  await service.list()
  for (const task of [taskId, sibling])
    service.remember({ projectId: id, id: task, creator: { id: user } } as DesktopProjectTask)
  const input = { targetId, projectId: id, taskId }
  await assert.rejects(service.tasks.update({ ...input, priority: 2 }))
  assert.equal(patchCount, 1)
  assert.deepEqual(removed, [])
  taskDenied = true
  await assert.rejects(service.tasks.get(input))
  assert.deepEqual(removed, [taskId])
  service.allowed(id, sibling)
  projectDenied = true
  await assert.rejects(service.tasks.get({ ...input, taskId: sibling }))
  assert.deepEqual(removed, [taskId, id])
  assert.throws(() => service.known(id))
})
test("并发详情确认撤权后，旧详情与更新回执都不能重新授予同号任务或成员权限", async () => {
  const { session, directory } = fixture()
  const taskId = randomUUID(),
    input = { targetId, projectId: id, taskId }
  let release!: (data: Record<string, unknown>) => void
  const pending = new Promise<Record<string, unknown>>((resolve) => {
    release = resolve
  })
  let revoked = false,
    writes = 0
  const dispatch: ProjectDispatch = async ({ path, method }) => {
    if (path === "/projects") return { projects: [{ id, name: "项目", is_personal: false }] }
    if (path === "/projects/" + id) return { id }
    if (method === "PATCH") writes++
    if (revoked) throw { code: "not_found" }
    return pending
  }
  const service = createProjects({ session, directory, dispatch }, {} as never, () => {})
  await service.list()
  const item = { id: taskId, projectId: id, creator: { id: user } } as DesktopProjectTask
  service.remember(item)
  const verify = service.allowed(id, taskId)
  service.remember(item)
  verify()
  const old = service.tasks.get(input).then(service.remember)
  const update = service.tasks.update({ ...input, priority: 2 }).then(service.remember)
  revoked = true
  await assert.rejects(service.tasks.get(input), { code: "not_found" })
  assert.throws(() => service.allowed(id, taskId), { code: "forbidden" })
  service.remember({ ...item, creator: { ...item.creator, id: randomUUID() } })
  assert.throws(verify, { code: "forbidden" })
  release({
    id: taskId,
    project_id: id,
    title: "旧详情",
    description: "",
    priority: 2,
    status: "todo",
    labels: [],
    creator: { id: user, name: "旧成员" },
    created_at: "",
    updated_at: "",
  })
  await Promise.all([old, update].map((result) => assert.rejects(result, { code: "forbidden" })))
  assert.equal(writes, 1)
  await assert.rejects(service.names([user]), { code: "forbidden" })
  service.allowed(id, taskId)
})
test("删除成功立即撤销任务和人员授权，迟到的分页与详情无效，不影响其他任务", async () => {
  const { session, directory } = fixture()
  const taskId = randomUUID(),
    sibling = randomUUID(),
    input = { targetId, projectId: id, taskId }
  const row = {
    id: taskId,
    project_id: id,
    creator: { id: user, name: "甲" },
    title: "待删除",
    description: "",
    status: "todo",
    priority: 1,
    labels: [],
    created_at: "",
    updated_at: "",
  }
  let release!: (data: Record<string, unknown>) => void
  const pending = new Promise<Record<string, unknown>>((resolve) => {
    release = resolve
  })
  const removed: string[] = []
  let writes = 0,
    lookups = 0
  session.client.contacts.getUsers = async () => {
    lookups++
    return []
  }
  const dispatch: ProjectDispatch = async ({ method, path }) => {
    if (path === "/projects") return { projects: [{ id, name: "项目", is_personal: false }] }
    if (method === "DELETE") {
      writes++
      return { task_id: taskId }
    }
    return pending
  }
  const service = createProjects({ session, directory, dispatch }, {} as never, (p, t) =>
    removed.push(t ?? p),
  )
  await service.list()
  service.remember({ projectId: id, id: taskId, creator: { id: user } } as DesktopProjectTask)
  service.remember({ projectId: id, id: sibling, creator: { id: app } } as DesktopProjectTask)
  const verify = service.allowed(id, taskId)
  const page = service.tasks
    .list({ targetId, projectId: id, cursor: "next" })
    .then((result) => result.items.forEach(service.remember))
  const detail = service.tasks.get(input).then(service.remember)
  assert.equal(await service.tasks.delete(input), taskId)
  release({ ...row, tasks: [row] })
  const results = await Promise.allSettled([page, detail])
  assert.throws(verify, { code: "forbidden" })
  assert.deepEqual(
    results.map((result) => result.status),
    ["rejected", "rejected"],
  )
  assert.throws(() => service.allowed(id, taskId), { code: "forbidden" })
  await assert.rejects(service.names([user]), { code: "forbidden" })
  assert.equal(lookups, 0)
  assert.equal(writes, 1)
  assert.deepEqual(removed, [taskId])
  service.allowed(id, sibling)
})

test("项目和任务写入只把派发后的损坏数据标为待核对；明确拒绝和提交前校验保持原分类", async () => {
  const { session, directory } = fixture()
  const taskId = randomUUID(),
    input = { targetId, projectId: id, taskId }
  let writes = 0
  let response: unknown = { success: true, data: {} }
  const dispatch = projectTransport(async ({ method }) => {
    if (method === "GET")
      return JSON.stringify({
        success: true,
        data: { projects: [{ id, name: "项目", is_personal: false }] },
      })
    writes++
    return JSON.stringify(response)
  })
  const p = createProjects({ session, directory, dispatch }, {} as never, () => {})
  await p.list()
  p.remember({ id: taskId, projectId: id, creator: { id: user } } as DesktopProjectTask)
  const create = () => p.create({ targetId, name: "新建", groupIds: [] })
  const code = (work: Promise<unknown>) =>
    work.then(
      () => "success",
      (error) => accountFailure(error, true).code,
    )
  assert.equal(await code(p.create({ targetId, name: "", groupIds: [] })), "invalid_project_name")
  assert.equal(await code(p.tasks.create({ targetId, projectId: id, title: "" })), "invalid_input")
  assert.equal(writes, 0)
  response = { success: false, error: { code: "forbidden" } }
  assert.equal(await code(create()), "forbidden")
  response = { success: true, data: {} }
  for (const run of [
    create,
    () => p.tasks.create({ ...input, title: "任务" }),
    () => p.tasks.update({ ...input, priority: 1 }),
    () => p.tasks.addComment({ ...input, content: "评论" }),
    () => p.tasks.delete(input),
  ]) {
    const before: number = writes
    assert.equal(await code(run()), "unconfirmed")
    assert.equal(writes, before + 1)
  }
  response = { success: true, data: { id: "bad", name: "异常编号" } }
  assert.equal(await code(create()), "unconfirmed")
  response = { success: true, data: { task_id: randomUUID() } }
  assert.equal(await code(p.tasks.delete(input)), "unconfirmed")
  p.allowed(id, taskId)
  await assert.rejects(p.tasks.get(input), { code: "invalid_response" })
})

test("正文移除原图立即撤销授权，迟到的旧详情与已消费的上传许可不能恢复它", async () => {
  const files = taskFiles(),
    image = randomUUID(),
    markdown = "![样本](attachment:" + image + ")"
  files.uploaded(image)
  files.remember(markdown)
  const late = files.readTask(async () => ({ description: markdown }) as DesktopProjectTask)
  files.remember("已移除图片")
  await late
  assert.throws(() => files.assert(image))
  assert.throws(() => files.check(markdown))
})
test("正文和评论分别授权。刷新首屏或重新核对评论发现引用消失时撤销访问", async () => {
  const files = taskFiles(),
    image = randomUUID(),
    markdown = "![评论图](attachment:" + image + ")"
  const row = { type: "commented", content: markdown } as ProjectTaskActivity
  const empty = async () => ({ items: [], nextCursor: null })
  files.remember(markdown)
  await files.activities({ cursor: "page2", limit: 10 }, async () => ({
    items: [row],
    nextCursor: null,
  }))
  files.remember("")
  files.assert(image)
  await assert.rejects(
    files.verifyComment(image, async (query) => {
      assert.equal(query.cursor, "page2")
      return empty()
    }),
  )
  assert.throws(() => files.assert(image))
  const late = files.activities({ cursor: "page2" }, async () => ({
    items: [row],
    nextCursor: null,
  }))
  await files.activities({}, empty)
  await assert.rejects(late)
  assert.throws(() => files.assert(image))
})
