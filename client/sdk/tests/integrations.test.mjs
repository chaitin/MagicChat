import test from 'node:test'
import assert from 'node:assert/strict'
import { createIntegrations } from '../dist/typescript/integrations.js'
import { desktopIntegrationHost } from '../dist/hosts/integration-desktop.js'
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const resourceId = 'document-1'
const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const deferred = () => Promise.withResolvers()
async function fixture(t, handle = () => {}) {
  const calls = []
  const client = await createIntegrations({
    serverId: 'test',
    serverUrl: 'https://chat.test',
    userId,
    host: desktopIntegrationHost(async (op, signal) => {
      calls.push(op)
      const override = await handle(op, signal)
      if (override !== undefined) return override
      if (op.action === 'pkce') return { verifier: 'v'.repeat(64), challenge: 'c'.repeat(43) }
      if (op.action === 'chat') {
        if (op.path === '/info') return { documents_enabled: true }
        if (op.path === '/rtc/launch')
          return {
            enabled: true,
            url: 'https://meet.test',
            identity_origin: 'https://issuer.test',
          }
        if (op.path === '/documents/workspace')
          return {
            url: 'https://docs.test/studio/',
            origins: ['https://docs.test'],
            identity_origin: 'https://issuer.test',
            integrations: ['magicdoc'],
          }
        if (op.path === '/auth/oidc-bootstrap')
          return {
            code: 'one-use',
            consume_url: 'https://issuer.test/oidc/native-session',
          }
      }
      if (op.url?.endsWith('/api/v1/preferences'))
        return { receive_calls: 'members', do_not_disturb: false }
      if (op.url?.endsWith('/native/login'))
        return {
          transaction: 'transaction',
          authorize_url: 'https://issuer.test/oidc/authorize?state=state',
        }
      if (op.url?.endsWith('/oidc/native-code'))
        return { code: 'authorization-code', state: 'state' }
      if (op.url?.endsWith('/native/session'))
        return {
          token: 'meeting-only-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          principal: { user_id: userId },
        }
      return { ok: true }
    }),
  })
  t.after(() => client.close())
  return { client, calls }
}

test('one WASM core resolves document and meeting destinations with bounded parameters', async (t) => {
  const { client, calls } = await fixture(t)
  const opened = await client.documents.open({
    integrationId: 'magicdoc',
    resourceId,
  })
  assert.equal(opened.url, 'https://docs.test/studio/docs/document-1')
  await assert.rejects(
    client.documents.open({ integrationId: 'other', resourceId }),
    /integration_disabled/,
  )
  await assert.rejects(
    client.documents.open({
      integrationId: 'magicdoc',
      resourceId: '../escape',
    }),
    /invalid_resource/,
  )
  await assert.rejects(client.meetings.open({ path: '//evil.test' }), /invalid/)
  await assert.rejects(client.meetings.open({ params: { token: 'secret' } }), /invalid/)
  assert.equal(
    (await client.meetings.open({ path: '/meetings/' + sessionId })).url,
    'https://meet.test/meetings/' + sessionId,
  )
  for (const media_mode of ['audio', 'video']) {
    assert.equal(
      (await client.meetings.open({ path: '/', params: { media_mode } })).url,
      `https://meet.test/?media_mode=${media_mode}`,
    )
  }
  await assert.rejects(client.meetings.open({ path: '/meetings/new' }), /invalid_id/)
  assert.ok(calls.every((op) => op.action === 'chat'))
})

test('module watch is account scoped, observes updates and stops on close', async (t) => {
  const { client } = await fixture(t)
  const events = []
  client.subscribe((event) => events.push(event))
  await client.modules.watch()
  await client.modules.get()
  assert.ok(events.some((e) => e.name === 'integrations.changed' && e.data.documentsEnabled))
  await client.close()
  await assert.rejects(client.documents.workspace(), /closed/)
})

const documentAuthorize = 'https://issuer.test/oidc/authorize?client_id=magicdoc&state=state&redirect_uri=' +
  encodeURIComponent('https://docs.test/studio/auth/callback')
test('native document recovery consumes a one-use code outside the WebView and pins the callback', async (t) => {
  const { client, calls } = await fixture(t)
  const events = []
  client.subscribe(event => events.push(event))
  const result = await client.documents.reauthenticate({ authorizeUrl: documentAuthorize, transaction: 'view-1' })
  assert.equal(result.callbackUrl, 'https://docs.test/studio/auth/callback?code=authorization-code&state=state')
  const consume = calls.find(op => op.url?.endsWith('/oidc/native-code'))
  assert.deepEqual(consume.body, { code: 'one-use', view_transaction: 'view-1' })
  assert.equal(consume.form, true)
  assert.equal(consume.headers.Authorization, undefined)
  assert.equal(JSON.stringify(events).includes('authorization-code'), false)
})

test('native document recovery rejects foreign issuers, callbacks, clients, and forced interactive login', async (t) => {
  const { client, calls } = await fixture(t)
  for (const [field, value] of [
    ['redirect_uri', 'https://evil.test/studio/auth/callback'],
    ['redirect_uri', 'https://docs.test/studio/auth/callback?other=1'],
    ['redirect_uri', 'https://docs.test/other'],
    ['client_id', 'unregistered'], ['prompt', 'login'], ['max_age', '0'],
  ]) {
    const url = new URL(documentAuthorize)
    url.searchParams.set(field, value)
    await assert.rejects(client.documents.reauthenticate({ authorizeUrl: url.href, transaction: 'view-1' }), /invalid_authorize/)
  }
  for (const url of [documentAuthorize.replace('issuer.test', 'evil.test'), documentAuthorize + '&state=duplicate'])
    await assert.rejects(client.documents.reauthenticate({ authorizeUrl: url, transaction: 'view-1' }), /invalid_authorize/)
  assert.ok(calls.every(op => op.path !== '/auth/oidc-bootstrap' && op.action !== 'external'))
})

test('native document recovery rejects a mismatched OAuth state and a result after account shutdown', async (t) => {
  const gate = deferred()
  let entered
  const started = new Promise(resolve => { entered = resolve })
  const { client } = await fixture(t, async op => {
    if (!op.url?.endsWith('/oidc/native-code')) return
    entered()
    return gate.promise
  })
  const recovery = client.documents.reauthenticate({ authorizeUrl: documentAuthorize, transaction: 'view-1' })
  const rejected = assert.rejects(recovery, /closed|stopped/)
  await started
  await client.close()
  gate.resolve({ code: 'late-code', state: 'state' })
  await rejected
  const second = await fixture(t, op => op.url?.endsWith('/oidc/native-code') ? { code: 'code', state: 'wrong' } : undefined)
  await assert.rejects(second.client.documents.reauthenticate({ authorizeUrl: documentAuthorize, transaction: 'view-2' }), /invalid_authorize/)
})

test('native login is shared, pins the canonical issuer and keeps tokens out of public events', async (t) => {
  const { client, calls } = await fixture(t)
  const events = []
  client.subscribe((event) => events.push(event))
  await client.meetings.configureNative({
    deviceId: 'runtime',
    ringDeviceId: 'installation',
  })
  await Promise.all([
    client.meetings.request('/rtc/preferences'),
    client.meetings.request('/rtc/capabilities'),
  ])
  assert.equal(calls.filter((op) => op.url?.endsWith('/native/login')).length, 1)
  const bootstrap = calls.find((op) => op.path === '/auth/oidc-bootstrap')
  assert.equal(bootstrap.body.authorize_url, 'https://issuer.test/oidc/authorize?state=state')
  const consume = calls.find((op) => op.url?.endsWith('/oidc/native-code'))
  assert.equal(consume.url, 'https://issuer.test/oidc/native-code')
  assert.equal(consume.headers.Authorization, undefined)
  await client.meetings.request('/rtc/sessions/' + sessionId + '/invitations', 'POST', {
    user_ids: [userId],
  })
  const invite = calls.at(-1)
  assert.equal(invite.url, 'https://meet.test/api/v1/meetings/' + sessionId + '/invite')
  assert.deepEqual(invite.body, { principal_ids: [userId] })
  assert.equal(invite.headers.Authorization, 'Bearer meeting-only-token')
  assert.equal(invite.headers['X-RTC-Ring-Device-ID'], 'installation')
  assert.equal(JSON.stringify(events).includes('meeting-only-token'), false)
  await assert.rejects(
    client.meetings.request('/api/v1/native/session', 'POST'),
    /invalid_meeting_path/,
  )
})

test('native directory searches preserve query parameters and encoded values through WASM', async (t) => {
  const { client, calls } = await fixture(t)
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  for (const path of [
    '/api/v1/directory/users?query=alice',
    '/api/v1/directory/users?keyword=/rtc/preferences/invitations',
    '/api/v1/directory/users?keyword=%E5%BC%A0',
    '/api/v1/directory/groups?query=Alice%20%26%20Bob%2FQA%3F',
    '/api/v1/directory/users?query=%E5%BC%A0&cursor=a%2Fb%3D&limit=20&offset=0',
  ]) {
    assert.deepEqual(await client.meetings.request(path), { ok: true })
    assert.equal(calls.at(-1).url, 'https://meet.test' + path)
  }
  const count = calls.length
  for (const path of [
    '/api/v1/%64irectory/users?query=alice',
    '/api/v1/directory/%75sers?query=alice',
    '/api/v1/directory/users?token=%E5%BC%A0',
  ]) {
    await assert.rejects(client.meetings.request(path), /invalid_meeting_path/)
  }
  assert.equal(calls.length, count)
})

test('native credentials refresh once and replay writes with the original idempotency key', async (t) => {
  let logins = 0, rejected = false
  const { client, calls } = await fixture(t, op => {
    if (op.url?.endsWith('/native/session')) return {
      token: `credential-${++logins}`, expires_at: new Date(Date.now() + 3600000).toISOString(), principal: { user_id: userId },
    }
    if (op.url?.endsWith('/end') && !rejected) {
      rejected = true
      throw Object.assign(new Error('expired native authority'), { status: 401, code: 'meeting_unauthorized' })
    }
  })
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  await client.meetings.request('/rtc/sessions/' + sessionId + '/end', 'POST', {})
  const writes = calls.filter(op => op.url?.endsWith('/end'))
  assert.equal(logins, 2)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].headers['Idempotency-Key'], writes[1].headers['Idempotency-Key'])
  assert.deepEqual(writes.map(op => op.headers.Authorization), ['Bearer credential-1', 'Bearer credential-2'])
})

test('native credential renewal remains bounded when replacement is also rejected', async (t) => {
  const { client, calls } = await fixture(t, op => {
    if (op.url?.endsWith('/api/v1/preferences')) throw Object.assign(new Error('revoked'), { status: 401, code: 'meeting_unauthorized' })
  })
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  await assert.rejects(client.meetings.request('/rtc/preferences'), /authentication_required/)
  assert.equal(calls.filter(op => op.url?.endsWith('/native/session')).length, 2)
  assert.equal(calls.filter(op => op.url?.endsWith('/api/v1/preferences')).length, 2)
})

for (const reason of ['forbidden', 'network']) {
  test(`credential renewal ${reason} applies the pending-write retry policy`, async (t) => {
    let logins = 0, recovered = false
    const { client, calls } = await fixture(t, op => {
      if (op.url?.endsWith('/native/session') && ++logins === 2)
        throw Object.assign(new Error('renewal failed'), { status: reason === 'forbidden' ? 403 : undefined, code: reason })
      if (op.url?.endsWith('/api/v1/preferences') && op.method === 'PATCH' && !recovered)
        throw Object.assign(new Error('retired credential'), { status: 401, code: 'meeting_unauthorized' })
    })
    await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
    const original = { do_not_disturb: true }
    await assert.rejects(client.meetings.request('/rtc/preferences', 'PATCH', original), new RegExp(reason))
    const first = calls.find(op => op.url?.endsWith('/api/v1/preferences') && op.method === 'PATCH')
    recovered = true
    const changed = { do_not_disturb: false }
    if (reason === 'network') {
      await assert.rejects(client.meetings.request('/rtc/preferences', 'PATCH', changed), /operation_pending/)
      await client.meetings.request('/rtc/preferences', 'PATCH', original)
      const retried = calls.filter(op => op.url?.endsWith('/api/v1/preferences') && op.method === 'PATCH').at(-1)
      assert.equal(retried.headers['Idempotency-Key'], first.headers['Idempotency-Key'])
    } else {
      await client.meetings.request('/rtc/preferences', 'PATCH', changed)
      const next = calls.filter(op => op.url?.endsWith('/api/v1/preferences') && op.method === 'PATCH').at(-1)
      assert.notEqual(next.headers['Idempotency-Key'], first.headers['Idempotency-Key'])
    }
  })
}

test('lost write responses retain one idempotency key and reject a changed payload', async (t) => {
  let fail = true
  const { client, calls } = await fixture(t, (op) => {
    if (op.url?.endsWith('/invite') && fail)
      throw Object.assign(new Error('lost response'), { code: 'network' })
  })
  await client.meetings.configureNative({
    deviceId: 'runtime',
    ringDeviceId: 'installation',
  })
  const path = '/rtc/sessions/' + sessionId + '/invitations'
  await assert.rejects(client.meetings.request(path, 'POST', { targets: [] }), /network/)
  const key = calls.at(-1).headers['Idempotency-Key']
  assert.match(key, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  await assert.rejects(
    client.meetings.request(path, 'POST', { targets: [userId] }),
    /operation_pending/,
  )
  await client.meetings.request('/rtc/preferences')
  fail = false
  await client.meetings.request(path, 'POST', { targets: [] })
  assert.equal(calls.at(-1).headers['Idempotency-Key'], key)
})

test('closing rejects pending callers and cannot publish late account data', async (t) => {
  const gate = deferred(),
    entered = deferred()
  const { client } = await fixture(t, async (op) => {
    if (op.path === '/documents/workspace') {
      entered.resolve()
      return gate.promise
    }
  })
  const request = client.documents.workspace()
  const rejected = assert.rejects(request, /closed/)
  await entered.promise
  await client.close()
  gate.resolve({ url: 'https://other.test/studio/' })
  await rejected
})

test('the full Client routes document calls through its existing authenticated transport', async (t) => {
  const { fixture } = await import('./fixture.mjs')
  const f = await fixture(t, ({ path }) => {
    if (path === '/documents/workspace')
      return {
        url: 'https://docs.test/studio/',
        origins: ['https://docs.test'],
        identity_origin: 'https://issuer.test',
        integrations: ['magicdoc'],
      }
  })
  const client = await f.start()
  assert.equal(
    (await client.documents.open({ integrationId: 'magicdoc', resourceId })).url,
    'https://docs.test/studio/docs/document-1',
  )
  assert.equal(f.requests.filter((r) => r.path === '/documents/workspace').length, 1)
})

test('resource body projection preserves RTC references and document metadata without changing the raw message', async () => {
  const { readMessageBody } = await import('../dist/typescript/messages.js')
  const raw = {
    type: 'card',
    title: '视频通话',
    description: 'Call ended',
    url: `/meetings/${sessionId}`,
    rtc: {
      session_id: sessionId,
      purpose: 'session_ended',
      version: 2,
      media_mode: 'video',
      duration_seconds: 90,
    },
    extension: { future: true },
  }
  const before = structuredClone(raw)
  const meeting = readMessageBody(raw)
  assert.equal(meeting.type, 'card')
  assert.equal(meeting.rtc.duration_seconds, 90)
  assert.equal(meeting.description, raw.description)
  assert.equal(meeting.url, `/meetings/${sessionId}`)
  assert.deepEqual(readMessageBody(meeting), meeting)
  assert.deepEqual(raw, before)
  const card = readMessageBody({
    type: 'card',
    title: 'Report',
    description: 'Report',
    url: '/documents/external/magicdoc/document-1',
    format: 'docx',
    source: 'upload',
  })
  assert.equal(card.format, 'docx')
  assert.equal(card.source, 'upload')
})

test('concurrent callers of the same write share its key while UUID allocation yields', async (t) => {
  const gate = deferred(),
    reached = deferred()
  let count = 0
  const { client, calls } = await fixture(t, async (op) => {
    if (op.url?.endsWith('/invite')) {
      if (++count === 2) reached.resolve()
      await gate.promise
      return { ok: true }
    }
  })
  await client.meetings.configureNative({
    deviceId: 'runtime',
    ringDeviceId: 'installation',
  })
  const path = '/rtc/sessions/' + sessionId + '/invitations'
  const one = client.meetings.request(path, 'POST', { targets: [] })
  const two = client.meetings.request(path, 'POST', { targets: [] })
  await reached.promise
  const keys = calls
    .filter((op) => op.url?.endsWith('/invite'))
    .map((op) => op.headers['Idempotency-Key'])
  assert.equal(new Set(keys).size, 1)
  gate.resolve()
  await Promise.all([one, two])
})

test('legacy socket adapters publish only a typed invalidation, without forwarding private frames', async (t) => {
  const { client } = await fixture(t)
  const events = []
  client.subscribe((event) => events.push(event))
  await client.meetings.invalidate()
  assert.deepEqual(events, [{ name: 'meeting.invalidated', data: null }])
})

test('Rust controls native acceptance and invalidation without a UI orchestrator or public media credentials', async (t) => {
  const invitation = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const connection = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  let snapshot = {
    id: sessionId,
    version: 1,
    status: 'ringing',
    kind: 'call',
    media_mode: 'video',
    connection: null,
    connections: [],
    participants: [
      { user_id: userId, removed: false, audio_blocked: false, microphone_blocked: false },
    ],
    invitations: [
      {
        id: invitation,
        user_id: userId,
        status: 'pending',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      },
    ],
    allowed_actions: ['accept', 'reject'],
    server_time: new Date().toISOString(),
    room_id: resourceId,
  }
  const media = []
  const disconnected = deferred()
  let lateDisconnect
  let expiredAtEnd = false
  let sharing = false
  let cancelSharing = true
  let screenGate
  let microphoneOn = false
  let microphoneGate
  let microphoneReached
  const { client, calls } = await fixture(t, (op) => {
    if (op.url?.endsWith('/capabilities')) return { enabled: true, available: true }
    if (op.url?.includes('/meetings/active')) {
      if (snapshot.status === 'ended' && !expiredAtEnd) {
        expiredAtEnd = true
        throw Object.assign(new Error('expired'), { status: 401, code: 'meeting_unauthorized' })
      }
      return { sessions: [snapshot], next_offset: 0 }
    }
    if (op.url?.endsWith('/accept')) {
      snapshot = {
        ...snapshot,
        version: 2,
        status: 'active',
        allowed_actions: ['join', 'leave', 'end'],
      }
      return snapshot
    }
    if (op.url?.endsWith('/join')) {
      const c = {
        id: connection,
        user_id: userId,
        generation: 1,
        status: 'active',
        connection_phase: 'connected',
        phase_deadline: new Date(Date.now() + 20000).toISOString(),
      }
      snapshot = { ...snapshot, version: 3, connection: c, connections: [c] }
      return {
        snapshot,
        session_id: sessionId,
        connection_id: connection,
        room_id: resourceId,
        version: 3,
        token: 'PRIVATE-MEDIA-TOKEN',
        livekit_url: 'wss://media.test',
        expires_at: new Date(Date.now() + 20000).toISOString(),
        credential_status: 'issued',
      }
    }
    if (op.url?.endsWith('/respond_microphone')) {
      snapshot = { ...snapshot, version: snapshot.version + 1,
        participants: snapshot.participants.map(p => ({ ...p, microphone_request_id: null })) }
      return snapshot
    }
  })
  const events = []
  client.subscribe((event) => events.push(event))
  const release = client.meetings.attachMedia({
    requestPermissions: async () => {
      media.push('permission')
    },
    connect: async (result, onDisconnect) => {
      lateDisconnect = onDisconnect
      assert.equal(result.token, 'PRIVATE-MEDIA-TOKEN')
      media.push('connect')
    },
    disconnect: async () => {
      media.push('disconnect')
      disconnected.resolve()
    },
    microphone: async (enabled) => {
      if (enabled && microphoneGate) { microphoneReached.resolve(); await microphoneGate.promise }
      microphoneOn = enabled
    },
    camera: async () => {},
    screen: async (enabled) => { if (screenGate) await screenGate.promise; sharing = cancelSharing ? false : enabled },
    isScreenSharing: () => sharing,
  })
  t.after(release)
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  await client.meetings.control.start()
  assert.equal((await client.meetings.control.get()).incomingIds[0], sessionId)
  assert.equal(await client.meetings.control.accept(sessionId), 'accepted')
  assert.deepEqual(media, ['permission', 'connect'])
  assert.equal((await client.meetings.control.get()).mediaActive, true)
  await client.meetings.control.toggleScreen()
  assert.equal((await client.meetings.control.get()).screen, false, 'cancelled capture must stay off')
  cancelSharing = false
  await client.meetings.control.toggleScreen()
  assert.equal((await client.meetings.control.get()).screen, true, 'retry should start capture')
  await client.meetings.control.toggleScreen()
  assert.equal((await client.meetings.control.get()).screen, false)
  await client.meetings.control.toggleMicrophone()
  assert.equal(microphoneOn, true)
  snapshot = { ...snapshot, version: 4, participants: snapshot.participants.map(p => ({ ...p, microphone_mute_version: 1 })) }
  await client.meetings.control.refresh()
  assert.equal(microphoneOn, false, 'a new host mute must stop native microphone capture')
  assert.match((await client.meetings.control.get()).mutedNotice, /主持人静音/)
  await client.meetings.control.toggleMicrophone()
  assert.equal(microphoneOn, true, 'a host mute is not a persistent microphone ban')
  await client.meetings.control.refresh()
  assert.equal(microphoneOn, true, 'the same mute version must not mute a voluntary reopen')
  await client.meetings.control.toggleMicrophone()
  microphoneGate = deferred()
  microphoneReached = deferred()
  const openingMicrophone = client.meetings.control.toggleMicrophone()
  await microphoneReached.promise
  snapshot = { ...snapshot, version: 5, participants: snapshot.participants.map(p => ({ ...p, microphone_mute_version: 2 })) }
  await client.meetings.control.refresh()
  microphoneGate.resolve()
  await openingMicrophone
  assert.equal(microphoneOn, false, 'a host mute arriving during capture startup must roll back the late enable')
  microphoneGate = undefined
  await client.meetings.control.toggleMicrophone()
  assert.equal(microphoneOn, true)
  screenGate = deferred()
  const choosing = client.meetings.control.toggleScreen()
  // Let the media operation reach the pending chooser.
  for (let i = 0; i < 50 && !(await client.meetings.control.get()).busy; i++)
    await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal((await client.meetings.control.get()).busy, true)
  await client.meetings.control.toggleMicrophone()
  assert.equal(microphoneOn, false, 'mute must work while the chooser remains open')
  assert.equal((await client.meetings.control.get()).microphone, false)
  screenGate.resolve()
  await choosing
  const requestId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  snapshot = { ...snapshot, version: 6, participants: snapshot.participants.map(p => ({ ...p,
    microphone_request_id: requestId, microphone_request_expires_at: new Date(Date.now() + 60000).toISOString() })) }
  await client.meetings.control.refresh()
  microphoneGate = deferred()
  microphoneReached = deferred()
  const acceptingMicrophone = client.meetings.control.respondMicrophone(requestId, true)
  await microphoneReached.promise
  snapshot = { ...snapshot, version: snapshot.version + 1,
    participants: snapshot.participants.map(p => ({ ...p, microphone_mute_version: 3 })) }
  await client.meetings.control.refresh()
  microphoneGate.resolve()
  await acceptingMicrophone
  assert.equal(microphoneOn, false, 'host mute during request acceptance rolls back native microphone startup')
  assert.equal((await client.meetings.control.get()).microphone, false)
  assert.match((await client.meetings.control.get()).mutedNotice, /主持人静音/)
  microphoneGate = undefined
  await client.meetings.control.toggleMicrophone()
  assert.equal(microphoneOn, true, 'the user can still explicitly reopen after the mute')
  snapshot = { ...snapshot, version: snapshot.version + 1, status: 'ended', allowed_actions: [] }
  const refreshed = new Promise((resolve) => {
    const stop = client.subscribe((event) => {
      if (
        event.name === 'meeting.state' &&
        event.data.selected?.status === 'ended' &&
        !event.data.mediaActive
      ) {
        stop()
        resolve()
      }
    })
  })
  await client.meetings.invalidate()
  await refreshed
  await disconnected.promise
  assert.ok(media.includes('disconnect'))
  assert.equal(expiredAtEnd, true)
  assert.equal((await client.meetings.control.get()).syncError, '')
  assert.equal((await client.meetings.control.get()).error, '')
  assert.equal(JSON.stringify(events).includes('PRIVATE-MEDIA-TOKEN'), false)
  assert.equal(JSON.stringify(events).includes('meeting-only-token'), false)
  assert.equal(calls.filter((op) => op.url?.endsWith('/accept')).length, 1)
  await client.meetings.control.stop()
  assert.equal((await client.meetings.control.get()).busy, false)
  await client.meetings.control.start()
  lateDisconnect()
  assert.equal((await client.meetings.control.get()).recovering, false)
  assert.equal(calls.filter((op) => op.url?.endsWith('/join')).length, 1)
})

test('view effect replay waits for old cleanup and restores its Core subscription', async (t) => {
  const { RTCController } = await import('../dist/typescript/meeting-controller.js')
  let enabled = false
  const { client } = await fixture(t, (op) => {
    if (op.path === '/rtc/launch' && !enabled) return { enabled: false, url: '' }
    if (op.url?.endsWith('/capabilities')) return { enabled: true, available: true }
    if (op.url?.includes('/meetings/active')) return { sessions: [], next_offset: 0 }
  })
  const view = new RTCController(
    Promise.resolve(client),
    {
      requestPermissions: async () => {},
      connect: async () => {},
      disconnect: async () => {},
      microphone: async () => {},
      camera: async () => {},
      screen: async () => {},
    },
    userId,
  )
  t.after(() => view.stop())
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  const firstMount = view.start()
  view.stop()
  await view.start()
  await firstMount
  assert.equal(view.getSnapshot().enabled, false)
  enabled = true
  await client.modules.get()
  await view.refresh()
  assert.equal(view.getSnapshot().enabled, true)
  assert.equal(view.getModuleSnapshot().enabled, true)
})

for (const stage of ['permission', 'request']) test(`refreshing a remote meeting while takeover waits for ${stage} preserves the explicit admission`, async (t) => {
  const remoteId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const localId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const deadline = new Date(Date.now() + 60000).toISOString()
  const remote = { id: remoteId, user_id: userId, generation: 1, status: 'connected', connection_phase: 'connected', phase_deadline: null, recovery_deadline: deadline }
  let snapshot = { id: sessionId, version: 1, status: 'active', kind: 'meeting', media_mode: 'audio', connection: null,
    connections: [remote], participants: [{ user_id: userId }], invitations: [], allowed_actions: ['join', 'leave'],
    room_id: resourceId, server_time: new Date().toISOString() }
  const gate = deferred(), reached = deferred()
  const { client, calls } = await fixture(t, async (op) => {
    if (op.url?.endsWith('/capabilities')) return { enabled: true, available: true }
    if (op.url?.includes('/meetings/active')) return { sessions: [snapshot], next_offset: 0 }
    if (op.url?.endsWith('/meetings/' + sessionId)) return snapshot
    if (op.url?.endsWith('/takeover')) {
      if (stage === 'request') { reached.resolve(); await gate.promise }
      const retired = { ...remote, status: 'left', connection_phase: 'left', left_reason: 'superseded' }
      snapshot = { ...snapshot, version: 2, connections: [retired] }
      return { snapshot, session_id: sessionId, room_id: resourceId, version: 2, connection_id: remoteId, generation: 1,
        credential_status: 'unavailable', livekit_url: 'wss://media.test', expires_at: deadline }
    }
    if (op.url?.endsWith('/join')) {
      const local = { ...remote, id: localId, generation: 2 }
      snapshot = { ...snapshot, version: 3, connection: local, connections: [...snapshot.connections, local] }
      return { snapshot, session_id: sessionId, room_id: resourceId, version: 3, connection_id: localId, generation: 2,
        credential_status: 'issued', livekit_url: 'wss://media.test', token: 'test-media-token', expires_at: deadline }
    }
  })
  const release = client.meetings.attachMedia({
    requestPermissions: async () => { if (stage === 'permission') { reached.resolve(); await gate.promise } },
    connect: async () => {}, disconnect: async () => {}, microphone: async () => {}, camera: async () => {}, screen: async () => {},
  })
  t.after(release)
  await client.meetings.configureNative({ deviceId: 'runtime', ringDeviceId: 'installation' })
  await client.meetings.control.start()
  await client.meetings.control.open(sessionId)
  const takeover = client.meetings.control.takeover()
  await reached.promise
  await client.meetings.control.refresh()
  gate.resolve()
  await takeover
  const state = await client.meetings.control.get()
  assert.equal(state.mediaActive, true)
  assert.equal(state.selected.connection.id, localId)
  assert.equal(calls.filter(op => op.url?.endsWith('/join')).length, 1)
  const retiredLocal = { ...snapshot.connection, status: 'left', connection_phase: 'left', left_reason: 'superseded', superseded_by_other_device: true }
  snapshot = { ...snapshot, version: 4, connection: retiredLocal, connections: [retiredLocal] }
  await client.meetings.control.refresh()
  assert.equal((await client.meetings.control.get()).mediaActive, false)
  assert.equal((await client.meetings.control.get()).recovering, false)
  assert.equal(calls.filter(op => op.url?.endsWith('/join')).length, 1, 'a retired device cannot compete for the replacement lease')
})
