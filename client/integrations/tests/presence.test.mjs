import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const sid = '11111111-1111-4111-8111-111111111111'
const session = () => ({ id: sid, status: 'active', media_mode: 'video', ended_at: null,
  lease: { session_id: sid, connection_id: 'remote' },
  connections: [{ id: 'remote', status: 'connected', connection_phase: 'connected' }] })
const flush = async () => { for (let i=0;i<4;i++) await new Promise((resolve) => setImmediate(resolve)) }

// Real WASM with a controllable Host clock. Core selects every request and timer.
async function fixture(handler) {
  const core = (await WebAssembly.instantiate(await readFile(new URL('../dist/integrations.wasm', import.meta.url)), {})).instance.exports
  const encoder = new TextEncoder(), decoder = new TextDecoder()
  const waiting = new Map(), timers = [], calls = [], events = []
  let now = 0, sequence = 0
  let config = { enabled: true, url: 'https://meet.test', identity_origin: 'https://issuer.test' }
  function post(frame) {
    const bytes = encoder.encode(JSON.stringify({ ...frame, now }))
    const ptr = core.reserve_input(bytes.length)
    new Uint8Array(core.memory.buffer, ptr, bytes.length).set(bytes)
    const out = core.dispatch()
    const frames = JSON.parse(decoder.decode(new Uint8Array(core.memory.buffer, out, core.output_len())))
    for (const packet of frames) {
      if (packet.t === 'reply') {
        const task = waiting.get(packet.id)
        waiting.delete(packet.id)
        packet.error ? task?.reject(Error(packet.error)) : task?.resolve(packet.value)
      } else if (packet.t === 'event') events.push(packet)
      else if (packet.t === 'io' && packet.op === 'delay') timers.push({ id:packet.id, at:now+packet.args })
      else if (packet.t === 'io') {
        calls.push(packet.args)
        void Promise.resolve().then(async () => {
          if (packet.op === 'uuid') return crypto.randomUUID()
          const op = packet.args
          const override = await handler?.(op)
          if (override !== undefined) return override
          if (op.path === '/info') return { documents_enabled:true }
          if (op.path === '/rtc/launch') return { ...config }
          return { sessions:[] }
        }).then((value) => post({t:'done',id:packet.id,value}),
          (err) => post({t:'done',id:packet.id,error:err.message}))
      }
    }
  }
  const call = (op,args={}) => new Promise((resolve,reject) => {
    const id=++sequence
    waiting.set(id,{resolve,reject})
    post({t:'call',id,op,args})
  })
  await call('integrations.start',{serverId:'test',serverUrl:'https://chat.test',userId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})
  return {
    call,calls,events,
    config(value) { config={...config,...value} },
    get presence() { return events.filter((e) => e.name==='meeting.presence').at(-1)?.data ?? null },
    async advance(ms) {
      now+=ms
      const due=timers.filter((timer)=>timer.at<=now)
      for(const timer of due) { timers.splice(timers.indexOf(timer),1); post({t:'done',id:timer.id,value:null}) }
      await flush()
    },
  }
}

test('Core owns browser presence pagination and never rereads launch per page or refresh', async () => {
  const f=await fixture((op) => {
    if(op.action==='browser') return op.path.endsWith('offset=0') ? {sessions:[],next_offset:100} : {sessions:[session()],next_offset:null}
  })
  await f.call('integrations.modules')
  await f.call('integrations.meetings.presence.watch')
  await flush()
  assert.deepEqual(f.presence,{id:sid,media_mode:'video'})
  assert.deepEqual(f.calls.filter((op)=>op.action==='browser').map((op)=>op.path),['/api/v1/meetings/active?offset=0','/api/v1/meetings/active?offset=100'])
  await f.call('integrations.meetings.presence.refresh')
  assert.equal(f.calls.filter((op)=>op.path==='/rtc/launch').length,1)
  for(const op of f.calls.filter((op)=>op.action==='browser')) {
    assert.equal(op.method,'GET')
    assert.equal(op.url,op.body.configuration.url+op.path)
    assert.equal(op.headers,undefined)
  }
  await f.call('integrations.meetings.presence.stop')
  const count=f.calls.length
  await f.advance(5000)
  assert.equal(f.calls.length,count)
  assert.equal(f.presence,null)
})

test('Core expires unconfirmed presence at 30s and suspends reads in background', async () => {
  let unavailable=false
  const f=await fixture((op)=> {
    if(op.action==='browser') { if(unavailable) throw Error('network'); return {sessions:[session()]} }
  })
  await f.call('integrations.modules')
  await f.call('integrations.meetings.presence.watch')
  await flush()
  unavailable=true
  await f.advance(25000)
  assert.equal(f.presence.id,sid)
  await f.advance(5000)
  assert.equal(f.presence,null)
  await f.call('integrations.foreground',{foreground:false})
  const count=f.calls.length
  await f.advance(5000)
  assert.equal(f.calls.length,count)
  unavailable=false
  await f.call('integrations.foreground',{foreground:true})
  await flush()
  assert.equal(f.presence.id,sid)
})

test('configuration generations reject a late browser result across disable and re-enable', async () => {
  let release, blocked=false
  const gate=new Promise((resolve)=>{release=resolve})
  const f=await fixture(async (op)=> {
    if(op.action==='browser') {
      if(blocked) { blocked=false; await gate; return {sessions:[session()]} }
      return {sessions:[]}
    }
  })
  await f.call('integrations.modules')
  await f.call('integrations.meetings.presence.watch')
  await flush()
  blocked=true
  const pending=f.call('integrations.meetings.presence.refresh')
  const failure=assert.rejects(pending,/stale_configuration/)
  await flush()
  f.config({enabled:false})
  await f.call('integrations.modules')
  f.config({enabled:true})
  await f.call('integrations.modules')
  release()
  await failure
  await flush()
  assert.equal(f.presence,null)
  assert.ok(!f.events.some((event)=>event.name==='meeting.presence' && event.data?.id===sid))
})

test('Core expiration is independent of a stalled browser read and stop rejects its late reply', async () => {
  let pending=false, release
  const gate=new Promise((resolve)=>{release=resolve})
  const f=await fixture(async (op)=> {
    if(op.action==='browser') {
      if(pending) await gate
      return {sessions:[session()]}
    }
  })
  await f.call('integrations.modules')
  await f.call('integrations.meetings.presence.watch')
  await flush()
  pending=true
  await f.advance(25000)
  assert.equal(f.presence.id,sid)
  await f.advance(5000)
  assert.equal(f.presence,null)
  const events=f.events.length
  await f.call('integrations.meetings.presence.stop')
  release()
  await flush()
  assert.equal(f.presence,null)
  assert.equal(f.events.length,events)
})
