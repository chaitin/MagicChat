import assert from "node:assert/strict"
import test from "node:test"
import { bindReminders, type DesktopSession } from "../src/main/sdk/reminders.ts"

const tick = () => new Promise<void>((done) => setImmediate(done))
function fixture(historyVisibleFromSeq?: number) {
  const life = new AbortController(),
    events: string[] = [],
    rendered: string[] = [],
    opened: string[] = []
  let receive!: (value: unknown) => void,
    click = () => {},
    focused = false,
    revoked = false,
    showPreview = false
  let available = () => Promise.resolve(true)
  let changed!: (event: unknown) => void
  let readRoom = async () => ({
    id: "room",
    historyVisibleFromSeq,
    history_visible_from_seq: 1,
    lastReadSeq: 3,
  })
  const client = {
    notifications: {
      subscribe(fn: typeof receive) {
        receive = fn
        return () => events.push("取消通知")
      },
    },
    conversations: {
      get: () => readRoom(),
      watchUnreadSummary: () => () => events.push("取消未读"),
    },
    messages: {
      get: async (id: string) => ({
        id,
        conversation_id: "room",
        conversationId: "room",
        sendStatus: "sent",
        seq: 8,
        revoked,
      }),
    },
    subscribe: (fn: typeof changed) => {
      changed = fn
      return () => events.push("取消消息")
    },
  } as unknown as DesktopSession["client"]
  const reminders = bindReminders(
    {
      targetId: "t1",
      client,
      userId: "me",
      signal: life.signal,
      current: () => !life.signal.aborted,
      selected: () => "room",
    },
    {
      focused: () => focused,
      available: () => available(),
      settings: () => ({
        soundEnabled: true,
        desktopEnabled: true,
        showMessagePreview: showPreview,
      }),
      show(body, next) {
        rendered.push(body)
        click = next
        return () => events.push("关闭")
      },
      open: (target) => opened.push(target.messageId),
      play: () => events.push("声音"),
      badge: () => {},
    },
  )
  function send(messageId: string, userId = "me") {
    receive({ messageId, userId, conversationId: "room", sender: "测试", summary: "内部消息" })
  }
  return {
    life,
    rendered,
    events,
    opened,
    send,
    click: () => click(),
    reminders,
    focus(value: boolean) {
      focused = value
    },
    revoke() {
      revoked = true
    },
    preview() {
      showPreview = true
    },
    delay(gate: Promise<boolean>) {
      available = () => gate
    },
    pauseRoom(n: number) {
      let resume!: () => void, started!: () => void
      const waiting = new Promise<void>((resolve) => {
        started = resolve
      })
      const gate = new Promise<void>((resolve) => {
        resume = resolve
      })
      const get = readRoom
      readRoom = async () => {
        if (--n === 0) {
          started()
          await gate
        }
        return get()
      }
      return { waiting, resume }
    },
    withdraw(id: string) {
      revoked = true
      changed({ name: "messages.changed", data: { conversationId: "room", ids: [id] } })
    },
    removeRoom() {
      changed({ name: "conversations.changed", data: { ids: [], removed: ["room"] } })
    },
  }
}
test("历史起点收缩或字段异常时不向系统通知交付旧摘要", async () => {
  for (const floor of [9, Number.NaN]) {
    const f = fixture(floor)
    f.send("m")
    await tick()
    assert.deepEqual(f.rendered, [])
  }
})
test("当前前台会话、错账号和重复事件不发提醒；点击只路由一次且默认不携带正文", async () => {
  const f = fixture()
  f.focus(true)
  f.send("m1")
  f.focus(false)
  f.send("m2", "other")
  f.send("m3")
  f.send("m3")
  await tick()
  assert.deepEqual(f.rendered, ["收到新消息"])
  assert.deepEqual(f.events, ["声音"])
  f.click()
  f.click()
  await tick()
  assert.deepEqual(f.opened, ["m3"])
  f.preview()
  f.send("m4")
  await tick()
  assert.equal(f.rendered.at(-1), "测试：内部消息")
  f.revoke()
  f.click()
  await tick()
  assert.deepEqual(f.opened, ["m3"])
})
test("通知服务探测时锁屏或换号，迟到结果不能重新弹出；锁屏期间不响铃", async () => {
  for (const swap of [false, true]) {
    const f = fixture()
    let release!: (v: boolean) => void
    f.delay(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    f.send("old")
    await tick()
    if (swap) f.life.abort()
    else f.reminders.availability(true)
    f.send("blocked")
    release(true)
    await tick()
    assert.deepEqual(f.rendered, [])
    assert.equal(f.events.filter((e) => e === "声音").length, 1)
    f.life.abort()
    assert.equal(f.events.filter((e) => e.startsWith("取消")).length, 3)
  }
})
test("锁屏立即关闭已有通知；解锁不恢复旧点击", async () => {
  const f = fixture()
  f.send("first")
  await tick()
  f.reminders.availability(true)
  f.reminders.availability(false)
  f.click()
  await tick()
  assert.ok(f.events.includes("关闭"))
  assert.deepEqual(f.opened, [])
})
test("最终会话查询尚未返回时撤回，不显示旧摘要", async () => {
  const f = fixture()
  f.preview()
  const read = f.pauseRoom(2)
  f.send("removed")
  await read.waiting
  f.withdraw("removed")
  read.resume()
  await tick()
  assert.deepEqual(f.rendered, [])
})
test("点击后异步检查期间会话被移除，迟到的会话快照不得打开页面", async () => {
  const f = fixture()
  f.send("m")
  await tick()
  assert.equal(f.rendered.length, 1)
  const read = f.pauseRoom(1)
  f.click()
  await read.waiting
  f.removeRoom()
  read.resume()
  await tick()
  assert.deepEqual(f.opened, [])
})
