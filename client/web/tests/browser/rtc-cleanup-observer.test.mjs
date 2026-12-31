import { test } from 'vitest'
import assert from 'node:assert/strict'
import { observeRtcCleanup } from './rtc-cleanup-observer.mjs'

const status = { active_leases: 0, unconfirmed_rooms: 0 }
const media = { peers: ['closed'], tracks: [{readyState:'ended'}] }
async function run(readStatus = () => status, readMedia = () => media) {
  let clock = 0
  return observeRtcCleanup({readStatus, readMedia, timeoutMs:30000,
    now:()=>clock, sleep:async ms=>{clock+=ms}})
}
test('clean state ends after stable confirmation instead of full timeout', async()=>{
  const result=await run()
  assert.equal(result.completed,true)
  assert.equal(result.observed_seconds,2)
})
test('open capture cannot pass even when server is clear', async()=>{
  const result=await run(()=>status,()=>({...media,tracks:[{readyState:'live'}]}))
  assert.equal(result.completed,false)
  assert.equal(result.observed_seconds,30)
})
test('transient clean status resets confirmation window', async()=>{
  let n=0
  const result=await run(()=>++n===3?{...status,active_leases:1}:status)
  assert.equal(result.completed,true)
  assert.equal(result.observed_seconds,3.5)
})
test('server room leak cannot pass with closed media', async()=>{
  assert.equal((await run(()=>({...status,unconfirmed_rooms:1}))).completed,false)
})
