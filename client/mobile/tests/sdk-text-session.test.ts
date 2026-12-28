import assert from "node:assert/strict"
import { test } from "node:test"
import { createTextSession, type TextState } from "../src/features/conversation/composer/text-session.ts"
import { createDraftMentionTemplate } from "../src/features/conversation/composer/mention-draft.ts"
import { withDraftEditors } from "./draft-editor-fixture.ts"

function fixture() {
  const rows = new Map<string, Record<string, unknown>>()
  const sent: unknown[] = []
  let revision = 0
  const client = {
    drafts: {
      async saveVersion(id: string, value: Record<string, unknown>) {
        await this.save(id, value)
        return {revision: ++revision}
      },
      async get(id: string) {
        return rows.get(id) ?? null
      },
      async save(id: string, value: Record<string, unknown>) {
        rows.set(id, value)
      },
      async clear(id: string) {
        rows.delete(id)
      },
    },
    messages: {
      async send(value: unknown) {
        const {consumeDraft, ...message} = value as { consumeDraft?: { revision: number }; conversationId: string }
        assert.equal(consumeDraft?.revision, revision)
        const following=rows.get(message.conversationId)?.following
        if(following)rows.set(message.conversationId,following as Record<string,unknown>)
        else rows.delete(message.conversationId)
        sent.push(message)
        return { localId: 5 }
      },
    },
  }
  withDraftEditors(client)
  function open(id = "room") {
    let state: TextState = { value: "", phase: "loading" }
    let replacements = 0
    const session = createTextSession(client, id, (s, replaced) => {
      if (replaced) replacements++
      state = s
    })
    return { ...session, state: () => state, replacements: () => replacements }
  }
  return { rows, client, open, sent }
}

test("重开草稿保留提及位置，SDK 收到结构化提及而非显示名", async () => {
  const { open, sent } = fixture()
  const first = open()
  await first.ready
  first.edit("@所有人 进度", [{ targetType: "all", id: "all", label: "所有人", start: 0, end: 4 }])
  await first.close()
  const second = open()
  await second.ready
  const draft = second.state()
  assert.equal(draft.mentions?.length, 1)
  await second.send(undefined, createDraftMentionTemplate(draft.value, draft.mentions ?? []))
  assert.deepEqual(sent, [{ conversationId: "room", body: { type: "text", content: "{(@user/all)} 进度" } }])
})

test("引用随本次消息进入 SDK，后续普通文本不带上一条的引用", async () => {
  const { open, sent } = fixture()
  const editor = open()
  await editor.ready
  editor.edit("答复")
  await editor.send("original")
  editor.edit("普通文本")
  await editor.send()
  assert.deepEqual(sent, [
    { conversationId: "room", body: { type: "text", content: "答复" }, replyToMessageId: "original" },
    { conversationId: "room", body: { type: "text", content: "普通文本" } },
  ])
  await editor.close()
})

test("草稿只属于当前 Client 和会话；退出时最后一次保存先于立即重开的读取", async () => {
  const { open, client } = fixture()
  const first = open()
  await first.ready
  const gate = Promise.withResolvers<void>(),
    save = client.drafts.save
  client.drafts.save = async (id, value) => {
    await gate.promise
    await save(id, value)
  }
  first.edit("第一版")
  const pending = first.flush()
  first.edit("最终版")
  const closing = first.close()
  const second = open(),
    other = open("other"),
    otherAccount = fixture().open()
  await Promise.all([other.ready, otherAccount.ready])
  assert.equal(second.state().phase, "loading")
  assert.equal(other.state().value, "")
  assert.equal(otherAccount.state().value, "")
  gate.resolve()
  await Promise.all([pending, closing, second.ready])
  assert.equal(second.state().value, "最终版")
  second.edit("")
  await second.close()
  const next = open()
  await next.ready
  assert.equal(next.state().value, "")
})

test("最后一页保存失败，立即重开仍能取回原文和提及；重试成功后以磁盘为准", async () => {
  const { open, client, rows } = fixture()
  rows.set("room", { text: "旧的内容" })
  const first = open()
  await first.ready
  const save = client.drafts.save
  const gate = Promise.withResolvers<void>()
  client.drafts.save = () => gate.promise
  const mentions = [{ targetType: "user" as const, id: "alice", label: "小李", start: 0, end: 3 }]
  first.edit("@小李 最新内容", mentions)
  const closing = first.close()
  const next = open()
  gate.reject(Error("storage"))
  await Promise.all([closing, next.ready])
  assert.equal(next.state().value, "@小李 最新内容")
  assert.deepEqual(next.state().mentions, mentions)
  assert.match(next.state().warning!, /未保存/)
  const other = fixture().open()
  await other.ready
  assert.equal(other.state().value, "")
  client.drafts.save = save
  await next.flush()
  assert.equal(next.state().warning, undefined)
  assert.equal(rows.get("room")?.text, "@小李 最新内容")
  await next.close()
  rows.set("room", { text: "SDK 后续更新" })
  const reopened = open()
  await reopened.ready
  assert.equal(reopened.state().value, "SDK 后续更新")
  await reopened.close()
})

test("已在写盘时离开，清空失败也不把旧草稿带回输入框", async () => {
  const { open, client, rows, sent } = fixture()
  rows.set("room", { text: "不再需要" })
  const editor = open()
  await editor.ready
  const clear = client.drafts.clear
  client.drafts.clear = async () => { throw Error("storage") }
  editor.edit("")
  const pending = editor.flush()
  await editor.close()
  await pending
  const restored = open()
  await restored.ready
  assert.equal(restored.state().value, "")
  assert.match(restored.state().warning!, /未保存/)
  client.drafts.clear = clear
  await restored.close()
  assert.equal(rows.has("room"), false)
  assert.deepEqual(sent, [])
})

test("同一会话两页共享未落盘的编辑和发送锁，定位页受理后旧模板不能再提交", async () => {
  const { open, client, sent, rows } = fixture()
  const original = open()
  await original.ready
  original.edit("同一份草稿")
  const located = open()
  await located.ready
  assert.equal(located.state().value, "同一份草稿")
  const gate = Promise.withResolvers<void>()
  const send = client.messages.send
  client.messages.send = async (value) => {
    await gate.promise
    return send(value)
  }
  const pending = located.send()
  const phase = original.state().phase
  const second = original.send()
  gate.resolve()
  await Promise.all([pending, second])
  assert.equal(phase, "sending")
  await located.close()
  assert.equal(original.state().value, "")
  assert.equal(original.replacements(), 1)
  assert.equal(rows.has("room"), false)
  await original.send(undefined, "同一份草稿")
  assert.equal(sent.length, 1)
  original.edit("新草稿")
  await original.send(undefined, "同一份草稿")
  assert.equal(sent.length, 1)
  original.edit("同一份草稿")
  await original.send()
  assert.equal(sent.length, 2, "用户明确重新输入同样的内容仍然可以发送")
  await original.close()
})

test("定位页回执丢失时所有页面一起暂停，离场的旧页面不能修改、解除核对或发送", async () => {
  const { open, client, rows } = fixture()
  const a = open()
  await a.ready
  a.edit("未确认")
  await a.flush()
  const b = open()
  await b.ready
  let calls = 0
  client.messages.send = async () => {
    calls++
    throw { outcome: "unknown" }
  }
  await b.send()
  await b.close()
  await b.close()
  b.edit("过期编辑")
  await b.resolveReview(true)
  await a.send()
  await a.sendOther("media", async () => {
    calls++
  })
  assert.equal(calls, 1)
  assert.equal(a.state().phase, "review")
  assert.equal(rows.get("room")?.review, "text")
  await a.resolveReview(true)
  assert.equal(a.state().value, "未确认")
  await b.send()
  assert.equal(calls, 1)
  await a.close()
})

test("另一个页面修改提及后同步更新，关闭它不影响原页，跨会话和跨实例互不干扰", async () => {
  const { open } = fixture()
  const original = open(),
    located = open(),
    other = open("other"),
    another = fixture().open()
  await Promise.all([original.ready, located.ready, other.ready, another.ready])
  located.edit("@所有人 到齐", [{ targetType: "all", id: "all", label: "所有人", start: 0, end: 4 }])
  assert.equal(original.state().mentions?.[0].id, "all")
  assert.equal(located.replacements(), 0)
  assert.equal(original.replacements(), 1)
  assert.equal(other.state().value, "")
  assert.equal(another.state().value, "")
  await located.close()
  original.edit("最后一版")
  assert.equal(located.state().value, "@所有人 到齐")
  await Promise.all([original.close(), other.close(), another.close()])
  const reopened = open()
  await reopened.ready
  assert.equal(reopened.state().value, "最后一版")
  await reopened.close()
})

test("处理中进入的页面等待同一结果，过期核对框不能清除更新的待核对消息", async () => {
  const { open, client } = fixture()
  const first = open()
  await first.ready
  const gate = Promise.withResolvers<void>()
  client.messages.send = async () => {
    await gate.promise
    throw { outcome: "unknown" }
  }
  first.edit("第一条")
  const pending = first.send()
  const next = open()
  const phase = next.state().phase
  await first.close()
  gate.resolve()
  await pending
  assert.equal(phase, "sending")
  const prior = next.state()
  assert.equal(prior.phase, "review")
  await next.resolveReview(false, prior)
  next.edit("第二条")
  await next.send()
  await next.resolveReview(false, prior)
  assert.equal(next.state().phase, "review")
  assert.equal(next.state().value, "第二条")
  await next.close()
})

test("本地受理前保留草稿，重复点击不重复创建任务，受理后才清空", async () => {
  const { open, sent, client, rows } = fixture()
  const gate = Promise.withResolvers<void>(),
    send = client.messages.send
  client.messages.send = async (input) => {
    await gate.promise
    return send(input)
  }
  const a = open()
  await a.ready
  a.edit("  测试  ")
  await a.flush()
  const pending = a.send()
  a.send()
  assert.equal(a.state().phase, "sending")
  assert.equal(rows.get("room")?.text, "  测试  ")
  gate.resolve()
  await pending
  assert.deepEqual(sent, [{ conversationId: "room", body: { type: "text", content: "测试" } }])
  assert.equal(rows.size, 0)
  assert.equal(a.state().value, "")
})

test("等待文字受理时可输入下一句，重复发送被拦截，旧回执不能清掉新的提及", async () => {
  const { open, client, sent, rows } = fixture()
  const editor = open()
  await editor.ready
  const gate = Promise.withResolvers<void>()
  const send = client.messages.send
  client.messages.send = async (input) => {
    await gate.promise
    return send(input)
  }
  editor.edit("第一句")
  const pending = editor.send()
  const mentions = [{ targetType: "all" as const, id: "all", label: "所有人", start: 0, end: 4 }]
  editor.edit("@所有人 第二句", mentions)
  editor.send()
  gate.resolve()
  await pending
  assert.equal(sent.length, 1)
  assert.equal(editor.state().value, "@所有人 第二句")
  assert.equal(editor.replacements(), 0, "不能重建当前输入框")
  await editor.close()
  assert.deepEqual(rows.get("room"), { text: "@所有人 第二句", mentions })
  const reopened = open()
  await reopened.ready
  await reopened.send()
  assert.deepEqual(sent[1], { conversationId: "room", body: { type: "text", content: "{(@user/all)} 第二句" } })
})

test("原子受理尚未结束时切后台即持久化下一句，离开重开后仍可读取", async () => {
  const { open, client,rows } = fixture()
  const editor = open()
  await editor.ready
  const clearing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const send = client.messages.send
  client.messages.send = async (value) => {
    clearing.resolve()
    await finish.promise
    return send(value)
  }
  editor.edit("第一句")
  const pending = editor.send()
  await clearing.promise
  editor.edit("第二句")
  await editor.flush()
  assert.deepEqual(rows.get("room"),{text:"第一句",review:"text",following:{text:"第二句"}})
  await editor.close()
  const reopened = open()
  finish.resolve()
  await Promise.all([pending, reopened.ready])
  assert.equal(reopened.state().value, "第二句")
  await reopened.close()
})

test("未受理时保留原文和后续输入，提及位置随之移动，当前输入框不重建", async () => {
  const { open, client, rows } = fixture()
  client.messages.send = async () => { throw Error("not_accepted") }
  const editor = open()
  await editor.ready
  editor.edit("第一句")
  const pending = editor.send()
  editor.edit("@所有人 第二句", [{ targetType: "all", id: "all", label: "所有人", start: 0, end: 4 }])
  assert.equal(await pending, false)
  const draft = editor.state()
  assert.equal(draft.value, "第一句\n@所有人 第二句")
  assert.equal(createDraftMentionTemplate(draft.value, draft.mentions ?? []), "第一句\n{(@user/all)} 第二句")
  assert.equal(rows.get("room")?.text, draft.value)
  assert.equal(editor.replacements(), 0)
  await editor.close()
})

test("回执不明时只核对上一句，重开后清除或恢复上一句都保留下一句", async () => {
  for (const restore of [false, true]) {
    const { open, client, rows } = fixture()
    client.messages.send = async () => { throw { outcome: "unknown" } }
    const editor = open()
    await editor.ready
    editor.edit("待核对")
    const pending = editor.send()
    editor.edit("下一句")
    await pending
    await editor.close()
    const next = open()
    await next.ready
    assert.equal(next.state().phase, "review")
    assert.equal(next.state().value, "待核对")
    await next.resolveReview(restore)
    assert.equal(next.state().value, restore ? "待核对\n下一句" : "下一句")
    assert.deepEqual(rows.get("room"), { text: next.state().value })
    await next.close()
  }
})

test("发送结果不明不重放；原子受理后不再单独清除草稿", async () => {
  const { open, client, rows } = fixture()
  let calls = 0
  const send = client.messages.send
  client.messages.send = async (value) => {
    calls++
    if (calls === 1) throw Object.assign(Error(), { outcome: "unknown" })
    return send(value)
  }
  const a = open()
  await a.ready
  a.edit("原输入")
  await a.send()
  assert.equal(calls, 1)
  assert.equal(a.state().value, "原输入")
  assert.match(a.state().warning!, /未确认/)
  assert.equal(rows.get("room")?.text, "原输入")
  assert.equal(a.state().phase, "review")
  await a.send()
  assert.equal(calls, 1)
  await a.resolveReview(false)
  assert.equal(a.state().value, "")
  assert.equal(calls, 1)
  client.drafts.clear = async () => {
    throw Error()
  }
  a.edit("新输入")
  await a.send()
  assert.equal(calls, 2)
  assert.equal(a.state().value, "")
  assert.equal(a.state().warning, undefined)
  assert.equal(rows.has("room"), false)
  await a.close()
  assert.equal(calls, 2)
})

test("进程丢失回执后重开仍须手动核对；恢复编辑不触发发送", async () => {
  const { open, client, rows } = fixture()
  let count = 0
  client.messages.send = async () => {
    count++
    throw { outcome: "unknown" }
  }
  const first = open()
  await first.ready
  first.edit("需要核对")
  await first.send()
  await first.close()
  const next = open()
  await next.ready
  assert.equal(next.state().phase, "review")
  await next.send()
  assert.equal(count, 1)
  await next.resolveReview(true)
  assert.equal(count, 1)
  assert.equal(next.state().value, "需要核对")
  assert.deepEqual(rows.get("room"), { text: "需要核对" })
})

test("录音及附件受理结果不明不会重复提交或覆盖文字草稿，标记写入失败时不发出", async () => {
  const { open, client, rows } = fixture()
  let calls = 0
  const editor = open()
  await editor.ready
  editor.edit("未发送的文字")
  const dispatch = async () => {
    calls++
    throw { outcome: "unknown" }
  }
  await editor.sendOther("media", dispatch)
  await editor.sendOther("media", dispatch)
  assert.equal(calls, 1)
  assert.deepEqual(rows.get("room"), { text: "未发送的文字", review: "media" })
  await editor.resolveReview(false)
  assert.equal(editor.state().value, "未发送的文字")
  await editor.sendOther("transcript", async () => {
    calls++
  })
  assert.deepEqual(rows.get("room"), { text: "未发送的文字" })
  client.drafts.save = async () => {
    throw Error("storage")
  }
  await editor.sendOther("media", dispatch)
  assert.equal(calls, 2)
})
