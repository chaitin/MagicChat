import assert from "node:assert/strict"
import { test } from "node:test"
import { createBridge, type SDKModule } from "../modules/magicchat-sdk/bridge.ts"
import { SpeechSession } from "../../sdk/typescript/portable/speech.ts"

const target = {
  serverId: "test",
  serverUrl: "https://example.test",
  userId: "00000000-0000-4000-8000-000000000001",
}

function fixture() {
  const listeners = new Set<(event: { id: string; frame: string }) => void>()
  const calls: string[] = []
  const ids: string[] = []
  const native: SDKModule = {
    accountKey: async () => "a".repeat(64),
    listAccounts: async () => "[]",
    loadAccount: async () => null,
    saveAccount: async () => {},
    removeAccount: async () => {},
    addListener(_, listener) {
      listeners.add(listener)
      return { remove: () => listeners.delete(listener) }
    },
    async openEngine(id) {
      ids.push(id)
    },
    async post(_, frame) {
      calls.push(frame)
    },
    async close(id) {
      calls.push("close:" + id)
    },
    async release(id) {
      calls.push("release:" + id)
    },
  }
  function emit(id: string, frame: string) {
    for (const f of listeners) f({ id, frame })
  }
  return { native, bridge: createBridge(native), emit, calls, ids, listeners }
}

test("应用读取只绑定当前引擎，取消、离页和同账号重开不会交付迟到数据", async () => {
  const { bridge, native, ids, emit } = fixture()
  const waiting = Promise.withResolvers<string>()
  const calls: unknown[][] = []
  native.readAppData = async (...args) => {
    calls.push(args)
    return waiting.promise
  }
  const a = bridge.openEngine(target, null, () => {})
  const read = bridge.appReader(target)
  const cancel = new AbortController()
  const first = read("projectList", "next", cancel.signal)
  cancel.abort()
  await assert.rejects(first, /cancelled/)
  const signal = new AbortController().signal
  await assert.rejects(bridge.appReader({...target,serverId:"other"})("projectList",null,signal), {code:"account_changed"})
  const late = read("projectDetail", "p", signal)
  const closing = a.close()
  await assert.rejects(late, {code:"account_changed"})
  waiting.resolve("不再交付")
  emit(ids[0], '{"t":"closed"}')
  await closing
  const b = bridge.openEngine(target,null,()=>{})
  await assert.rejects(read("projectList",null,signal), {code:"account_changed"})
  assert.deepEqual(calls, [[ids[0],"projectList","next"],[ids[0],"projectDetail","p"]])
  native.readAppData = async () => "新实例"
  assert.equal(await bridge.appReader(target)("projectList",null,signal), "新实例")
  const end = b.close()
  emit(ids[1], '{"t":"closed"}')
  await end
})

test("旧原生包没有应用读取能力时不回落至聊天请求", async () => {
  const { bridge, calls } = fixture()
  bridge.openEngine(target, null, () => {})
  await assert.rejects(bridge.appReader(target)("projectList",null,new AbortController().signal), /native_upgrade_required/)
  assert.deepEqual(calls, [])
})

test("关闭等原生回执、消息有序，重开同一账号不会接收旧事件", async () => {
  const { bridge, emit, calls, ids, listeners } = fixture()
  const first: string[] = [],
    second: string[] = []
  const a = bridge.openEngine(target, null, (frame) => first.push(frame))
  a.post("1")
  a.post("2")
  const closing = a.close()
  assert.equal(closing, a.close())
  a.post("3")
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ["1", "2", "close:" + ids[0]])
  const closed = '{"t":"closed"}'
  emit(ids[0], closed)
  await closing
  const b = bridge.openEngine(target, null, (frame) => second.push(frame))
  emit(ids[0], "旧消息")
  emit(ids[1], "新消息")
  assert.deepEqual(first, [closed])
  assert.deepEqual(second, ["新消息"])
  const end = b.close()
  emit(ids[1], closed)
  await end
  assert.equal(listeners.size, 0)
})

test("打开失败时不泄漏原生异常内容，清理监听器并停止投递", async () => {
  const { native, bridge, listeners, calls } = fixture()
  native.openEngine = async () => {
    throw Error("原生私有错误")
  }
  const events: string[] = []
  const engine = bridge.openEngine(target, null, (raw) => events.push(raw))
  engine.post("不应发出")
  await engine.close()
  assert.deepEqual(
    events.map((raw) => JSON.parse(raw)),
    [{ t: "fatal", error: "mobile_failure" }],
  )
  assert.equal(listeners.size, 0)
  assert.equal(calls.length, 1)
})

test("投递失败后仍等原生关闭回执，期间不再传递业务事件", async () => {
  const { native, bridge, emit, ids, calls, listeners } = fixture()
  const events: string[] = []
  native.post = async () => {
    throw Error("模拟投递失败")
  }
  const engine = bridge.openEngine(target, null, (raw) => events.push(JSON.parse(raw).t))
  emit(ids[0], '{"t":"ready","value":{"closeAck":true}}')
  engine.post("1")
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(calls, ["close:" + ids[0]])
  assert.equal(listeners.size, 1)
  emit(ids[0], '{"t":"event"}')
  emit(ids[0], '{"t":"closed"}')
  await engine.close()
  assert.deepEqual(events, ["ready", "fatal", "closed"])
  assert.equal(listeners.size, 0)
})

test("关闭失败或回执丢失都拒绝交接，不允许打开下一个引擎", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  for (const reject of [false, true]) {
    const { native, bridge, listeners } = fixture()
    if (reject)
      native.close = async () => {
        throw Error("失败")
      }
    const engine = bridge.openEngine(target, null, () => {})
    const rejected = assert.rejects(engine.close(), /sdk_close_unconfirmed/)
    await new Promise((r) => setImmediate(r))
    if (!reject) t.mock.timers.tick(30001)
    await rejected
    assert.equal(listeners.size, 0)
    assert.throws(() => bridge.openEngine(target, null, () => {}), /sdk_close_unconfirmed/)
  }
})

test("旧包不启用识别，原生通道只接受本实例的音频及一次提交，同账号重开后旧录音不可用", async () => {
  const { native, bridge } = fixture()
  const listeners = new Map<string, Parameters<SDKModule["addListener"]>[1]>()
  native.addListener = (name, fn) => {
    listeners.set(name, fn)
    return {
      remove() {
        listeners.delete(name)
      },
    }
  }
  const engine = bridge.openEngine(target, null, () => {})
  assert.equal(bridge.speechFactory(target), undefined)
  let id = "",
    stream = ""
  const frames: number[][] = []
  native.openSpeech = async (engineId, streamId) => {
    id = engineId
    stream = streamId
  }
  native.writeSpeech = async (engineId, streamId, data) => {
    assert.equal(engineId, id)
    assert.equal(streamId, stream)
    frames.push([...data])
  }
  native.closeSpeech = async () => {}
  const createSocket = bridge.speechFactory(target)!
  assert.equal(bridge.speechFactory({ ...target, serverId: "other" }), undefined)
  const result: string[] = []
  const client = new SpeechSession({open:createSocket}, new AbortController().signal, {
    onCompleted: (value) => result.push(value),
  })
  const ready = client.connect()
  const emit = listeners.get("onSpeech")!
  emit({ id, stream: "old", frame: '{"type":"ready"}' })
  assert.equal(client.getState(), "connecting")
  emit({ id, stream, frame: '{"type":"ready"}' })
  await ready
  client.sendAudio(new Uint8Array([1, 0, 2, 0]).buffer)
  client.commit()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(frames, [[1, 0, 2, 0], []])
  emit({ id, stream, frame: '{"type":"completed","text":"测试"}' })
  emit({ id, stream, frame: '{"type":"completed","text":"迟到"}' })
  assert.deepEqual(result, ["测试"])
  const closing = engine.close()
  listeners.get("onFrame")!({ id, frame: '{ "t" : "closed" }' })
  await closing
  const next = bridge.openEngine(target, null, () => {})
  assert.throws(createSocket, /已失效/)
  const newSocket = bridge.speechFactory(target)!()
  newSocket.close()
  const end = next.close()
  listeners.get("onFrame")!({ id, frame: '{"t":"closed"}' })
  await end
  assert.equal(listeners.size, 0)
})

for (const timing of ["before", "same-turn"] as const) {
  test(
    "cancelled native download releases its file exactly once: " + timing,
    async () => {
      const { bridge, native } = fixture();
      bridge.openEngine(target, null, () => {});
      const released: string[] = [];
      native.releaseAppFile = async (uri) => {
        released.push(uri);
      };
      let finish!: (value: string) => void;
      native.readAppData = () =>
        new Promise((resolve) => {
          finish = resolve;
        });
      const cancel = new AbortController();
      const download = bridge.appReader(target)(
        "documentDownload",
        "document",
        cancel.signal,
      );
      if (timing === "same-turn") finish("file:///native/download");
      cancel.abort();
      await assert.rejects(download, /cancelled/);
      if (timing === "before") finish("file:///native/download");
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(released, ["file:///native/download"]);
    },
  );
}

test("a successful native download transfers file ownership to its caller", async () => {
  const { bridge, native } = fixture();
  bridge.openEngine(target, null, () => {});
  const released: string[] = [];
  native.releaseAppFile = async (uri) => {
    released.push(uri);
  };
  native.readAppData = async () => "file:///native/download";
  const cancel = new AbortController();
  const uri = await bridge.appReader(target)(
    "documentOriginal",
    "document",
    cancel.signal,
  );
  cancel.abort();
  assert.deepEqual(released, []);
  await bridge.releaseAppFile(uri);
  assert.deepEqual(released, [uri]);
});
