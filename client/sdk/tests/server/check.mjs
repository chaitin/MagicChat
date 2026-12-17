import { createClient } from '../../dist/typescript/index.js'
import { login, desktopHost, createAuth } from '../../dist/hosts/desktop.js'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const [serverUrl, conversationId, peer, app] = process.argv.slice(2)
const info = await createAuth({ serverUrl, serverId: 'sdk-e2e' }).getInfo()
assert.equal(info.passwordLoginEnabled, true)
const { session, ...target } = await login({
  serverUrl,
  serverId: 'sdk-e2e',
  email: 'sdk-owner@example.test',
  password: 'test-password',
})
const directory = mkdtempSync(join(tmpdir(), 'im-e2e-'))
// 提前本机到期时间，不修改服务端会话，实际执行一次原生凭据轮换。
let rotations = 0,
  cleared = false
const c = await createClient({
  ...target,
  host: desktopHost({
    directory,
    session: { ...session, expires_at: new Date(Date.now() + 60000).toISOString() },
    onSession: (value) => {
      if (!value) {
        cleared = true
        return
      }
      assert.notEqual(value.refresh_token, session.refresh_token)
      rotations++
    },
  }),
})
const waitFor = (predicate) =>
  new Promise((resolve, reject) => {
    const stop = c.subscribe((e) => {
      if (predicate(e)) {
        stop()
        clearTimeout(timer)
        resolve(e.data)
      }
    })
    const timer = setTimeout(() => {
      stop()
      reject(new Error('未收到预期事件'))
    }, 6000)
  })
try {
  const ready = waitFor((e) => e.name === 'connection.changed' && e.data === 'ready')
  await c.start()
  await ready
  const me = await c.account.getMe()
  assert.equal(rotations, 1)
  assert.equal(me.id, target.userId)
  assert.equal(me.email, 'sdk-owner@example.test')
  assert.equal(me.token, undefined)
  const projects = await c.request({ method: 'GET', path: '/projects', query: { limit: 10 } })
  assert.ok(Array.isArray(projects.projects))
  const tasks = '/projects/' + projects.personal_project.id + '/tasks'
  const task = await c.request({ method: 'POST', path: tasks, body: { title: '联调任务' } })
  assert.equal(task.project_id, projects.personal_project.id)
  const taskPage = await c.request({ method: 'GET', path: tasks, query: { keyword: '联调', limit: 10 } })
  assert.ok(taskPage.tasks.some((v) => v.id === task.id))
  const removed = await c.request({ method: 'DELETE', path: tasks + '/' + task.id })
  assert.equal(removed.task_id, task.id)
  assert.equal(rotations, 1)
  const changed = await c.account.updateProfile({
    nickname: '联调昵称',
    avatar: '/assets/avatars/builtin/07.webp',
  })
  assert.equal(changed.nickname, '联调昵称')
  assert.equal(changed.avatar, '/assets/avatars/builtin/07.webp')
  const avatarFile = join(directory, 'avatar.webp')
  writeFileSync(avatarFile, '并非 WebP 图片')
  await assert.rejects(c.account.uploadAvatar({ source: avatarFile }), { code: 'invalid_request' })
  assert.equal((await c.account.getMe()).avatar, changed.avatar)
  const webp = Buffer.alloc(30)
  webp.write('RIFF')
  webp.writeUInt32LE(22, 4)
  webp.write('WEBPVP8X', 8)
  webp.writeUInt32LE(10, 16)
  webp[24] = 255
  webp[27] = 255
  writeFileSync(avatarFile, webp)
  const uploadedAvatar = await c.account.uploadAvatar({ source: avatarFile })
  assert.ok(uploadedAvatar.avatar.includes('/avatars/users/' + me.id + '/'))
  assert.equal((await c.account.getMe()).avatar, uploadedAvatar.avatar)
  assert.equal((await c.contacts.getUser(me.id)).avatar, uploadedAvatar.avatar)
  const cards = await c.conversations.list({ refresh: true })
  const card = cards.find((x) => x.id === conversationId)
  assert.equal(card.name, '联调群')
  assert.equal(card.canSend, true)
  assert.equal(card.memberCount, 2)
  assert.ok(card.createdAt > 0)
  const contacts = await c.contacts.refresh()
  assert.ok(contacts.userCount >= 2)
  assert.equal((await c.contacts.listUsers({ keyword: '乙' }))[0].id, peer)
  assert.ok((await c.contacts.listGroups({ joined: true })).some((g) => g.id === conversationId))
  assert.ok((await c.contacts.listGroupMembers(conversationId)).some((m) => m.id === peer))
  assert.ok((await c.contacts.listApps()).some((a) => a.id === app))
  assert.equal((await c.contacts.getUser(peer)).name, '乙')
  assert.equal((await c.contacts.getApp(app)).name, '应用')
  assert.ok((await c.contacts.getGroup(conversationId)).members.user.member.includes(peer))
  const list = await c.conversations.list({ refresh: true })
  assert.ok(list.some((x) => x.id === conversationId))
  const accepted = waitFor((e) => e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent')
  const pending = await c.messages.send({
    conversationId,
    body: { type: 'text', content: '来自 SDK 的测试消息' },
  })
  assert.equal(pending.sendStatus, 'pending')
  const change = await accepted
  assert.ok(change)
  assert.deepEqual((await c.sync([conversationId])).failed, [])
  const query = { conversationId, refresh: true }
  const rows = (await c.messages.list(query)).messages
  assert.equal(rows.length, 1)
  const m = rows[0]
  assert.equal(m.localId, pending.localId)
  assert.equal(m.seq, 1)
  await c.conversations.markRead(conversationId, 1)
  await c.conversations.mute(conversationId)
  await c.conversations.pin(conversationId)
  await c.messages.react(conversationId, m.id, '👍', true)
  assert.ok(
    (await c.messages.listReactionUsers(conversationId, m.id, '👍')).some(
      (user) => user.id === target.userId,
    ),
  )
  assert.equal((await c.messages.locate({ conversationId, messageId: m.id })).targetIndex, 0)
  assert.equal((await c.messages.search({ conversationId, keyword: 'sdk' })).items[0].id, m.id)
  const found = await c.messages.searchCloud({
    keyword: '测试消息',
    conversationId,
    senderId: target.userId,
  })
  assert.equal(found.items[0]?.message.id, m.id)
  assert.equal(found.items[0].conversation.id, conversationId)
  assert.equal(found.items[0].message.sender_name, changed.nickname)
  const topic = (await c.topics.create(conversationId, m.id)).conversation
  const detail = await c.topics.get(topic.id)
  assert.equal(detail.parentConversation.id, conversationId)
  assert.equal(detail.sourceMessage.id, m.id)
  assert.equal(detail.canArchive, true)
  assert.equal(detail.canParticipate, false)
  const activeTopics = await c.topics.list({ parentId: conversationId, status: 'active', limit: 1 })
  assert.equal(activeTopics.items[0].id, topic.id)
  const page = await c.messages.list({ conversationId: topic.id, refresh: true })
  assert.equal(page.sourceMessage?.id, m.id)
  await c.topics.archive(topic.id)
  const archived = await c.topics.get(topic.id)
  assert.equal(archived.canArchive, false)
  assert.equal(archived.canParticipate, false)
  assert.equal(
    (await c.topics.list({ parentId: conversationId, status: 'archived' })).items[0].id,
    topic.id,
  )
  const another = waitFor((e) => e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent')
  const second = await c.messages.send({ conversationId, body: { type: 'text', content: '待撤回' } })
  await another
  const row = (await c.messages.list(query)).messages.find((m) => m.localId === second.localId)
  await c.messages.revoke(conversationId, row.id)
  assert.ok((await c.messages.list(query)).messages.find((m) => m.id === row.id).revoked_at)
  const source = join(directory, '附件测试.txt')
  writeFileSync(source, '附件上传与撤回')
  const uploaded = await c.attachments.upload({ source })
  assert.equal(readFileSync(new URL(uploaded.localUri), 'utf8'), '附件上传与撤回')
  const confirmation = waitFor(
    (e) => e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent',
  )
  const file = await c.messages.sendFile({ source, conversationId })
  const sent = await confirmation
  assert.equal(sent.localId, file.localId)
  const stored = await c.messages.get(sent.id)
  assert.ok(
    (await c.messages.listAttachments({ conversationId, keyword: '附件' })).items.some(
      (item) => item.id === sent.id,
    ),
  )
  assert.equal(stored.body.type, 'file')
  assert.equal(stored.body.name, '附件测试.txt')
  const nextFile = waitFor((e) => e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent')
  await c.messages.sendFile({ source, conversationId })
  const later = await nextFile
  const fileList = await c.messages.listCloudAttachments({ conversationId, limit: 1 })
  assert.equal(fileList.items[0].message_id, later.id)
  assert.ok(fileList.nextCursor)
  const previous = await c.messages.listCloudAttachments({
    conversationId,
    limit: 1,
    cursor: fileList.nextCursor,
  })
  assert.equal(previous.nextCursor, null)
  assert.equal(previous.items[0].message_id, sent.id)
  assert.equal(previous.items[0].file_id, stored.body.file_id)
  assert.equal(previous.items[0].size_bytes, stored.body.size_bytes)
  await c.messages.revoke(conversationId, later.id)
  await c.messages.revoke(conversationId, sent.id)
  assert.deepEqual(await c.messages.listCloudAttachments({ conversationId }), {
    items: [],
    nextCursor: null,
  })
  const denied = await c.attachments.getState(stored.body.file_id)
  assert.equal(denied.status, 'expired')
  await assert.rejects(c.attachments.get(stored.body.file_id), { code: 'attachment_unavailable' })
  const { id: dest } = await c.conversations.create({
    type: 'group',
    name: '转发目标',
    memberIds: [peer],
    appIds: [],
  })
  await c.groups.rename(dest, '目标群')
  await c.groups.setAnnouncement(dest, '测试公告')
  await c.groups.setVisibility(dest, 'public')
  assert.equal((await c.contacts.getGroup(dest)).name, '目标群')
  assert.equal((await c.contacts.getGroup(dest)).announcement, '测试公告')
  assert.ok((await c.contacts.listGroups({ visibility: 'public' })).some((g) => g.id === dest))
  await c.groups.setMemberRole(dest, { type: 'user', id: peer }, 'admin')
  assert.ok((await c.contacts.getGroup(dest)).members.user.admin.includes(peer))
  const input = {
    sourceConversationId: conversationId,
    clientForwardId: crypto.randomUUID(),
    messageIds: [m.id],
    targetConversationIds: [dest],
    mode: 'separate',
  }
  const forwarded = await c.messages.forward(input)
  assert.equal(forwarded.sentCount, 1)
  const [copy] = forwarded.results[0].messageIds
  assert.equal((await c.messages.forward(input)).results[0].messageIds[0], copy)
  assert.equal((await c.messages.get(copy)).body.content, m.body.content)
  await c.groups.dissolve(dest)
  assert.equal(await c.messages.get(copy), null)
  async function bounded(promise, label) {
    let timer
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(label + '超时')), 6500)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  // 两个真实原生会话共用现有测试路由。用回执和接收方落库双向检查 V2 链路。
  const { session: peerSession, ...peerTarget } = await login({
    serverUrl,
    serverId: target.serverId,
    email: 'sdk-peer@example.test',
    password: 'test-password',
  })
  const receiver = await createClient({
    ...peerTarget,
    host: desktopHost({ directory, session: peerSession }),
  })
  try {
    const connected = Promise.withResolvers()
    const stop = receiver.subscribe((e) => {
      if (e.name === 'connection.changed' && e.data === 'ready') connected.resolve()
    })
    await receiver.start()
    await bounded(connected.promise, '接收方握手')
    stop()
    const otherProjects = await receiver.request({ method: 'GET', path: '/projects' })
    assert.notEqual(otherProjects.personal_project.id, projects.personal_project.id)
    // 仅对本次内存测试账号创建的应用执行管理写入。
    const createdApp = await c.apps.create({
      name: '联调应用',
      description: '仅测试',
      visibility: 'restricted',
      userIds: [peer],
    })
    const ownedId = createdApp.app.id
    assert.equal(createdApp.syncPending, false)
    assert.ok(createdApp.connectionSecret.length > 0)
    assert.deepEqual(createdApp.app.userIds, [peer])
    assert.ok((await c.apps.listOwned()).some((a) => a.id === ownedId))
    assert.equal((await c.apps.get(ownedId)).connectionSecret, undefined)
    assert.ok((await c.apps.getCredentials(ownedId)).connectionSecret === createdApp.connectionSecret)
    assert.ok(!(await receiver.apps.listOwned()).some((a) => a.id === ownedId))
    await assert.rejects(receiver.apps.getCredentials(ownedId), { code: 'not_found' })
    await assert.rejects(receiver.apps.regenerateSecret(ownedId), { code: 'not_found' })
    const edited = await c.apps.update(ownedId, { name: '联调应用新名称' })
    assert.deepEqual(edited.app.userIds, [peer])
    assert.equal((await c.contacts.getApp(ownedId)).name, edited.app.name)
    const picture = await c.apps.uploadAvatar(ownedId, { source: avatarFile })
    assert.ok(picture.app.avatar.includes(ownedId))
    const rotated = await c.apps.regenerateSecret(ownedId)
    assert.ok(rotated.connectionSecret !== createdApp.connectionSecret)
    assert.ok((await c.apps.getCredentials(ownedId)).connectionSecret === rotated.connectionSecret)
    assert.equal((await c.apps.setEnabled(ownedId, false)).app.connectionStatus, 'disabled')
    assert.ok(!(await c.contacts.listApps({ owner: 'me' })).some((a) => a.id === ownedId))
    assert.equal((await c.apps.setEnabled(ownedId, true)).app.enabled, true)
    assert.equal(
      (await c.apps.update(ownedId, { visibility: 'public', userIds: [] })).app.visibility,
      'public',
    )
    assert.equal((await c.apps.delete(ownedId)).syncPending, false)
    await assert.rejects(c.apps.get(ownedId), { code: 'not_found' })
    const { id: direct } = await c.conversations.create({ type: 'direct', userId: peer })
    assert.equal((await c.conversations.get(direct, { refresh: true })).type, 'direct')
    assert.equal((await receiver.conversations.get(direct, { refresh: true })).type, 'direct')
    const report = waitFor((e) => e.name === 'device.reported' || e.name === 'device.failed')
    await c.device.setForeground(true)
    assert.deepEqual(await report, { platform: 'desktop', foreground: true })
    const status = Promise.withResolvers(),
      notice = Promise.withResolvers(),
      gone = Promise.withResolvers()
    let seen = false
    const off = receiver.typing.watch(
      direct,
      (value) => {
        if (value) status.resolve(value)
        else if (seen) gone.resolve()
      },
      status.reject,
    )
    const cancel = receiver.notifications.subscribe((value) => {
      if (value.conversationId === direct) notice.resolve(value)
    })
    await c.typing.start(direct, '正在编辑回复')
    const received = await bounded(status.promise, '对方输入状态')
    seen = true
    assert.equal(received.status, '正在编辑回复')
    assert.equal(received.sender.id, me.id)
    await c.messages.send({ conversationId: direct, body: { type: 'text', content: '双端实时联调' } })
    const delivered = await bounded(notice.promise, '收件人消息通知')
    await bounded(gone.promise, '输入状态清除')
    assert.equal(delivered.summary, '双端实时联调')
    assert.equal(delivered.senderId, me.id)
    assert.equal((await receiver.messages.get(delivered.messageId)).id, delivered.messageId)
    off()
    cancel()
    const background = waitFor((e) => e.name === 'device.reported' && e.data.foreground === false)
    await c.device.setForeground(false)
    await background
  } finally {
    await receiver.close()
  }
  await c.logout()
  assert.equal(cleared, true)
  console.log(
    '真实 Go 路由联调通过：创建者应用管理、跨账号权限、头像、启停和密钥轮换，以及原有 IM 和业务请求。',
  )
} finally {
  await c.close()
  rmSync(directory, { recursive: true })
}
