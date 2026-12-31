import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { EventEmitter } from "node:events"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { AuthFailure, isRecord } from "../src/shared/auth.ts"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}
async function flush() {
  for (let i = 0; i < 15; i++) await Promise.resolve()
}
function fixture(options: Record<string, unknown> = {}) {
  const timers = new Map<number, { callback: () => void; delay: number }>()
  let timerId = 0
  const sockets: FakeSocket[] = []
  class FakeSocket extends EventEmitter {
    static OPEN = 1
    static CLOSED = 3
    readyState = 1
    constructor(..._args: unknown[]) {
      super()
      sockets.push(this)
    }
    terminate() {
      if (this.readyState === 3) return
      this.readyState = 3
      this.emit("close")
    }
    close() {
      this.terminate()
    }
    send(_data: unknown, callback: (error?: Error) => void) {
      callback()
    }
    ready() {
      this.emit(
        "message",
        Buffer.from(JSON.stringify({ v: 1, kind: "event", event: "system.ready", payload: {} })),
        false,
      )
    }
  }
  const states: Array<{
    state: string
    phase?: string
    attempt?: number
    error?: { code: string }
  }> = []
  const exports = {} as any
  const source = readFileSync(
    new URL("../src/main/account/realtime-manager.ts", import.meta.url),
    "utf8",
  )
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    {
      exports,
      Buffer,
      URL,
      Date,
      setTimeout: (callback: () => void, delay: number) => {
        const id = ++timerId
        timers.set(id, { callback, delay })
        return id
      },
      clearTimeout: (id: number) => timers.delete(id),
      require: (name: string) =>
        name === "ws"
          ? FakeSocket
          : name === "node:crypto"
            ? { randomUUID: () => "id" }
            : name === "node:tls" ? { getCACertificates: () => [] } : { AuthFailure, isRecord },
    },
  )
  const manager = new exports.RealtimeManager({
    serverUrl: "https://example.test",
    token: "token",
    synchronize: async () => {},
    applyPresenceEvent: () => {},
    applyEvent: async () => {},
    onStateChange: (state: string, details: any) => states.push({ state, ...details }),
    ...options,
  })
  function tick() {
    const first = timers.entries().next().value!
    assert.ok(first)
    timers.delete(first[0])
    first[1].callback()
    return first[1].delay
  }
  return { manager, sockets, states, timers, tick, reconnectDelay: exports.reconnectDelay }
}
test("指数退避有抖动和上限，持续重试且close清理重试", async () => {
  const f = fixture()
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 100].map((n) => f.reconnectDelay(n, 1)),
    [1000, 2000, 4000, 8000, 16000, 30000, 30000],
  )
  assert.equal(f.reconnectDelay(3, 0), 3200)
  const started = f.manager.start().catch(() => {})
  f.sockets[0].terminate()
  assert.equal(f.sockets.length, 2)
  for (let i = 0; i < 10; i++) {
    f.sockets.at(-1)!.terminate()
    assert.equal(f.states.at(-1)!.phase, "waiting")
    assert.ok(f.tick() <= 30000)
  }
  f.sockets.at(-1)!.terminate()
  f.manager.close()
  assert.equal(f.timers.size, 0)
  await started
})
test("恢复后必须等待同步完成；重试不创建并发连接", async () => {
  const sync = deferred()
  const f = fixture({ synchronize: () => sync.promise })
  const started = f.manager.start()
  f.manager.retry()
  assert.equal(f.sockets.length, 1)
  f.sockets[0].ready()
  assert.equal(f.states.at(-1)!.phase, "synchronizing")
  f.manager.retry()
  assert.equal(f.sockets.length, 1)
  sync.resolve()
  await started
  assert.equal(f.states.at(-1)!.state, "ready")
  f.sockets[0].terminate()
  assert.equal(f.states.at(-1)!.phase, "connecting")
  f.manager.close()
})
test("同步中再次断线，不得由旧同步任务恢复ready或消费新连接事件", async () => {
  const old = deferred(),
    current = deferred()
  let calls = 0
  const f = fixture({ synchronize: () => (++calls === 1 ? old.promise : current.promise) })
  const started = f.manager.start().catch(() => {})
  f.sockets[0].ready()
  await flush()
  f.sockets[0].terminate()
  f.sockets[1].ready()
  await flush()
  assert.equal(calls, 1, "旧同步尚未结束，新连接不能并发同步")
  old.resolve()
  await flush()
  assert.equal(calls, 2)
  assert.notEqual(f.states.at(-1)!.state, "ready")
  current.resolve()
  await started
  assert.equal(f.states.at(-1)!.state, "ready")
  f.manager.close()
})
test("Token网络失败退避，认证失败永久停止并通知界面", async () => {
  let attempts = 0
  const f = fixture({
    token: async () => {
      attempts++
      throw new AuthFailure(attempts === 1 ? "network" : "expired_session", "失败")
    },
  })
  const started = f.manager.start()
  await flush()
  assert.equal(f.states.at(-1)!.phase, "waiting")
  f.tick()
  await assert.rejects(started)
  assert.equal(f.states.at(-1)!.state, "failed")
  assert.equal(f.states.at(-1)!.error?.code, "unauthorized")
  assert.equal(f.timers.size, 0)
})
test("401失效返回登录，403不伪装成登录失效，503重试", async () => {
  for (const status of [401, 403, 503]) {
    const f = fixture()
    const started = f.manager.start().catch(() => {})
    f.sockets[0].emit("unexpected-response", {}, { statusCode: status, resume() {} })
    if (status === 503) {
      assert.notEqual(f.states.at(-1)!.state, "failed")
      f.manager.close()
    } else {
      assert.equal(f.states.at(-1)!.state, "failed")
      assert.equal(
        f.states.at(-1)!.error?.code,
        status === 401 ? "unauthorized" : "realtime_handshake",
      )
    }
    await started
  }
})
test("同步500继续退避，非临时同步错误停止并展示原因", async () => {
  for (const code of ["http_500", "invalid_response"]) {
    const f = fixture({
      synchronize: async () => {
        throw new AuthFailure(code, "同步失败")
      },
    })
    const started = f.manager.start().catch(() => {})
    f.sockets[0].ready()
    await flush()
    assert.equal(f.states.at(-1)!.state === "failed", code === "invalid_response")
    f.manager.close()
    await started
  }
})

test("401可刷新Token时重连，不回登录", async () => {
  let token = "old"
  const f = fixture({ token: async (previous?: string) => (previous ? (token = "new") : token) })
  const started = f.manager.start()
  await flush()
  f.sockets[0].emit("unexpected-response", {}, { statusCode: 401, resume() {} })
  await flush()
  assert.equal(f.sockets.length, 2)
  f.sockets[1].ready()
  await started
  assert.equal(f.states.at(-1)!.state, "ready")
  f.manager.close()
})

for (const code of ["network", "timeout", "http_500"]) {
  test(`401刷新遭遇${code}后仍允许下一轮刷新Token`, async () => {
    let token = "old"
    let refreshes = 0
    const f = fixture({
      token: async (previous?: string) => {
        if (previous) {
          if (++refreshes === 1) throw new AuthFailure(code, "临时故障")
          token = "new"
        }
        return token
      },
    })
    const started = f.manager.start()
    await flush()
    f.sockets[0].emit("unexpected-response", {}, { statusCode: 401, resume() {} })
    await flush()
    assert.equal(f.sockets.length, 2)
    f.sockets[1].emit("unexpected-response", {}, { statusCode: 401, resume() {} })
    await flush()
    assert.equal(refreshes, 2)
    f.manager.retry()
    await flush()
    f.sockets.at(-1)!.ready()
    await started
    assert.equal(f.states.at(-1)!.state, "ready")
    f.manager.close()
  })
}

for (const code of ["network", "timeout", "http_500", "unauthorized", "invalid_response"]) {
  test(`实时事件失败${code}正确区分重连与永久失败`, async () => {
    const f = fixture({
      applyEvent: async () => {
        throw new AuthFailure(code, "事件失败")
      },
    })
    const started = f.manager.start()
    f.sockets[0].ready()
    await started
    f.sockets[0].emit(
      "message",
      Buffer.from(
        JSON.stringify({
          v: 1,
          kind: "event",
          event: "conversation.updated",
          payload: {},
        }),
      ),
      false,
    )
    await flush()
    const temporary = ["network", "timeout", "http_500"].includes(code)
    assert.equal(f.states.at(-1)!.state === "failed", !temporary)
    if (!temporary) assert.equal(f.states.at(-1)!.error?.code, code)
    else {
      f.sockets.at(-1)!.ready()
      await flush()
      assert.equal(f.states.at(-1)!.state, "ready")
    }
    f.manager.close()
  })
}

test("缓冲事件仍在落库时，新连接同步必须等待且不能消费新连接缓冲", async () => {
  const writing = deferred()
  let synchronizations = 0
  let events = 0
  const f = fixture({
    synchronize: async () => {
      synchronizations++
    },
    applyEvent: async () => {
      events++
      await writing.promise
    },
  })
  const started = f.manager.start()
  f.sockets[0].ready()
  f.sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        v: 1,
        kind: "event",
        event: "conversation.updated",
        payload: {},
      }),
    ),
    false,
  )
  await flush()
  assert.equal(events, 1)
  f.sockets[0].terminate()
  f.sockets[1].ready()
  await flush()
  assert.equal(synchronizations, 1)
  writing.resolve()
  await started
  assert.equal(synchronizations, 2)
  f.manager.close()
})

test("同步阶段认证失效停止重试", async () => {
  const f = fixture({
    synchronize: async () => {
      throw new AuthFailure("unauthorized", "失效")
    },
  })
  const started = f.manager.start()
  f.sockets[0].ready()
  await assert.rejects(started)
  assert.equal(f.states.at(-1)!.state, "failed")
  assert.equal(f.timers.size, 0)
})
