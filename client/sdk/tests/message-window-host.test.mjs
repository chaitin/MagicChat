import assert from 'node:assert/strict'
import test from 'node:test'
import { messagesAPI } from '../dist/typescript/messages.js'

for (const value of [undefined, { getRandomValues: (bytes) => bytes }]) {
  test('message windows are independent of global crypto: ' + (value ? 'partial' : 'absent'), async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
    const calls = []
    const messages = messagesAPI(async (op, args) => {
      calls.push({ op, args })
      return { messages: [], hasMoreBefore: false, hasMoreAfter: false }
    }, () => () => {})
    try {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value })
      const stop = messages.watch({ conversationId: 'room' }, () => {})
      const release = messages.observeUIWindow('room')
      await Promise.resolve()
      stop()
      release()
      await new Promise((resolve) => setImmediate(resolve))
      const opened = calls.filter((c) => c.op === 'messages.uiWindow.open')
      const closed = calls.filter((c) => c.op === 'messages.uiWindow.close')
      assert.equal(opened.length, 2)
      assert.notEqual(opened[0].args.windowId, opened[1].args.windowId)
      assert.deepEqual(closed.map((c) => c.args.windowId), opened.map((c) => c.args.windowId))
      assert.ok(calls.some((c) => c.op === 'messages.list'))
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor)
      else delete globalThis.crypto
    }
  })
}
