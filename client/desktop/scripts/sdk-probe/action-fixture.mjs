import assert from "node:assert/strict"
import { expectRead, messageAction } from "./isolated.mjs"
import { randomUUID } from "node:crypto"

// 只在回环收发用例中挂载，所有写入都是本进程内的合成数据。
export function actionFixture(id, rows, append, first) {
  const forwardCalls = [],
    commands = []
  const targets = ["转发目标甲", "转发目标乙"].map((name) => ({
    id: randomUUID(),
    name,
    type: "group",
    last_message_seq: 0,
    last_event_seq: 0,
    last_read_seq: 0,
    history_visible_from_seq: 1,
    can_send: true,
    hidden: false,
    pinned: false,
    muted: false,
  }))
  const topicId = randomUUID()
  let topic, source
  function topicInfo() {
    return {
      id: topicId,
      type: "topic",
      name: topic.topic_name,
      can_send: topic.can_send,
      topic: {
        archived: topic.archived,
        participating: topic.participating,
        parent_conversation_id: id,
        parent_conversation_name: "只读联调群",
        parent_conversation_type: "group",
        source_message_id: source.id,
        source_message_seq: source.seq,
        source_sender: source.sender,
      },
    }
  }
  function received(message) {
    if (message.body.type === "choice")
      message.choice = {
        my_option_ids: [],
        response_count: 0,
        options: message.body.options.map((o) => ({ id: o.id, response_count: 0 })),
      }
    if (message.body.type === "entity_card")
      message.body = {
        type: "card",
        title: "名片验收",
        description: "合成账号",
        url: "https://example.test/",
      }
  }
  function handle(path, body) {
    const base = "/conversations/" + id + "/messages/"
    if (path === base + "forward") {
      forwardCalls.push(body)
      const results = body.target_conversation_ids.map((cid) => {
        if (cid === targets[1].id && forwardCalls.length === 1)
          return {
            conversation_id: cid,
            status: "failed",
            error: { code: "forbidden", message: "测试拒绝" },
          }
        const target = targets.find((t) => t.id === cid)
        const message = {
          ...rows[0],
          id: randomUUID(),
          conversation_id: cid,
          seq: ++target.last_message_seq,
        }
        target.last_message = message
        return { conversation_id: cid, status: "sent", messages: [message] }
      })
      return {
        results,
        sent_count: results.filter((r) => r.status === "sent").length,
        failed_count: results.filter((r) => r.status === "failed").length,
      }
    }
    if (path.startsWith(base)) {
      const [mid, kind] = path.slice(base.length).split("/")
      const row = rows.find((r) => r.id === mid)
      if (!row) return null
      commands.push(kind)
      if (kind === "choice-response") {
        row.choice = {
          my_option_ids: body.option_ids,
          response_count: 1,
          options: row.choice.options.map((o) => ({
            ...o,
            response_count: body.option_ids.includes(o.id) ? 1 : 0,
          })),
        }
        return { choice: row.choice }
      }
      if (kind === "reactions") {
        const users = [row.sender]
        if (body.reacted) users.push({ type: "user", id: first.id })
        row.reactions = [
          { text: body.text, count: users.length, reacted_by_me: body.reacted, users },
        ]
        row.reaction_version = (row.reaction_version ?? 0) + 1
        return { reaction_version: row.reaction_version, reactions: row.reactions }
      }
      if (kind === "revoke") {
        const editable_body = row.body
        delete row.body
        row.revoked_at = new Date().toISOString()
        const system = append("撤回了一条消息")
        system.sender = { type: "system" }
        return { message: { ...row, editable_body }, system_message: system }
      }
      if (kind === "topic") {
        source = row
        topic = {
          id: topicId,
          type: "topic",
          name: "话题验收",
          topic_name: "话题验收",
          parent_conversation_id: id,
          source_message_seq: row.seq,
          source_message_id: row.id,
          participating: false,
          archived: false,
          can_send: false,
          hidden: false,
          history_visible_from_seq: 1,
          last_message_seq: 0,
          last_event_seq: 0,
          last_read_seq: 0,
        }
        return { created: true, conversation: topicInfo() }
      }
    }
    const pathTopic = "/conversations/topics/" + topicId
    if (topic && path === pathTopic)
      return {
        conversation: topicInfo(),
        parent_conversation: { id, name: "只读联调群", type: "group" },
        source_message: { ...source, summary: source.body.content },
        can_participate: !topic.participating,
        can_archive: topic.participating,
      }
    if (topic && path === pathTopic + "/participate") {
      commands.push("participate")
      topic.participating = true
      topic.can_send = true
      return { conversation: topicInfo() }
    }
    if (topic && path === pathTopic + "/archive") {
      commands.push("archive")
      topic.archived = true
      topic.can_send = false
      return { conversation: topicInfo() }
    }
    return null
  }
  async function verify(page) {
    const feed = page.getByRole("list", { name: "聊天记录" })
    const input = page.getByRole("combobox", { name: "输入消息" })
    const row = (text) => feed.getByRole("article").filter({ hasText: text }).first()
    const button = (name) => page.getByRole("button", { name, exact: true })
    const dialog = page.getByRole("dialog")
    await button("更多发送选项").click()
    await page.getByRole("menuitem", { name: "选择消息", exact: true }).click()
    await dialog.getByPlaceholder("请输入问题或说明").fill("会议时间验收")
    await dialog.getByPlaceholder("选项 1").fill("周一")
    await dialog.getByPlaceholder("选项 2").fill("周二")
    await dialog.locator('button[type="submit"]').click()
    await row("会议时间验收").getByRole("radio", { name: /周一/ }).click()
    await row("会议时间验收").getByRole("button", { name: "提交", exact: true }).click()
    await row("会议时间验收").locator('[role="radio"][data-state="checked"][disabled]').waitFor()
    await button("更多发送选项").click()
    await page.getByRole("menuitem", { name: "图表消息", exact: true }).click()
    await dialog.locator('button[type="submit"]').click()
    await feed.getByText("月度访问趋势", { exact: true }).first().waitFor()
    assert.equal(await input.inputValue(), "下一句尚未发送")
    console.log("通过：投票创建与答复、图表入队，保留原文字草稿")
    const sample = row("聊天记录第84条")
    const single = sample
      .getByRole("button", { name: "乙资料", exact: true })
      .filter({ has: page.locator('span[title="乙"]') })
    await single.click()
    await dialog.getByText("用户资料", { exact: true }).waitFor()
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await sample.getByRole("button", { name: "添加表情 赞" }).click()
    const multiple = sample.getByRole("button", { name: "查看表情 赞 的 2 位参与者" })
    await multiple.waitFor()
    assert.equal(await multiple.textContent(), "乙等人")
    await multiple.click()
    const participants = dialog.locator('[data-slot="scroll-area-viewport"]')
    await participants.getByText("乙", { exact: true }).waitFor()
    await participants.getByRole("img", { name: "乙头像" }).waitFor()
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await sample.getByRole("button", { name: "移除表情 赞" }).click()
    await sample.getByRole("button", { name: "移除表情 赞" }).waitFor({ state: "hidden" })
    await multiple.waitFor({ state: "hidden" })
    await single.waitFor()
    await messageAction(page, sample, "多选")
    await row("聊天记录第83条").getByRole("checkbox").click()
    await page.getByText("已选择 2 条消息").waitFor()
    await button("合并转发").click()
    for (const t of targets) await dialog.getByText(t.name, { exact: true }).click()
    await button("转发（2）").click()
    await button("仅重试失败会话").click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(forwardCalls.length, 2)
    assert.equal(forwardCalls[0].mode, "merged")
    assert.equal(forwardCalls[0].client_forward_id, forwardCalls[1].client_forward_id)
    assert.deepEqual(forwardCalls[1].target_conversation_ids, [targets[1].id])
    await sample.hover()
    await sample.getByRole("button", { name: "更多操作" }).click()
    await page.getByRole("menuitem", { name: "转发", exact: true }).click()
    await dialog.getByText(targets[0].name, { exact: true }).click()
    await button("转发（1）").click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(forwardCalls.length, 3)
    assert.equal(forwardCalls[2].mode, "separate")
    assert.equal(forwardCalls[2].message_ids.length, 1)
    assert.notEqual(forwardCalls[0].client_forward_id, forwardCalls[2].client_forward_id)
    console.log("通过：回应与取消、单条转发、合并转发部分失败只重试失败目标")
    await input.fill("")
    await messageAction(page, row("失败验收"), "撤回")
    await button("确认撤回").click()
    await button("重新编辑").click()
    await page.waitForFunction(
      () => document.querySelector('textarea[aria-label="输入消息"]')?.value === "失败验收",
    )
    await feed.getByText("撤回了一条消息", { exact: true }).waitFor()
    await expectRead(page)
    await messageAction(page, sample, "创建话题")
    await button("确认创建话题").click()
    const sidebar = page.getByRole("navigation", { name: "对话列表" })
    const topicRow = sidebar.getByRole("button", { name: /话题验收/ })
    await topicRow.waitFor()
    const titles = await sidebar.getByRole("button").allTextContents()
    const index = titles.findIndex((text) => text.includes("话题验收"))
    assert.ok(index > 0 && titles[index - 1].includes("只读联调群"))
    await sample.getByRole("button", { name: "查看话题", exact: true }).click()
    await button("参与话题").click()
    await button("确认参与话题").click()
    await button("参与话题").waitFor({ state: "hidden" })
    assert.equal(await button("归档话题").count(), 0)
    await button("对话设置").click()
    const footer = dialog.locator('[data-slot="dialog-footer"]').filter({ hasText: "删除对话" })
    await footer.getByRole("button", { name: "归档话题", exact: true }).click()
    await button("确认归档话题").click()
    await topicRow.waitFor({ state: "hidden" })
    assert.deepEqual(commands, [
      "choice-response",
      "reactions",
      "reactions",
      "revoke",
      "topic",
      "participate",
      "archive",
    ])
    console.log("通过：本人撤回后重新编辑不重发、话题创建、明确参与及归档")
  }
  return {
    handle,
    verify,
    received,
    states: () => (topic ? [...targets, topic] : targets),
    source: () => source,
  }
}
