import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

// 只使用本轮临时账号。所有管理命令和任务写入都停留在回环进程内。
export function officeFixture(groupId, first, peer, presence) {
  const appId = randomUUID(),
    projectId = randomUUID(),
    taskId = randomUUID(),
    otherId = randomUUID(),
    now = new Date().toISOString()
  const app = {
    id: appId,
    name: "办公助手",
    description: "合成应用",
    enabled: true,
    visibility: "creator",
    user_ids: [],
    avatar: "",
    connection_status: "offline",
    created_at: now,
    updated_at: now,
  }
  const secret = randomUUID()
  const direct = {
    id: randomUUID(),
    name: "目录私聊",
    type: "direct",
    history_visible_from_seq: 1,
    last_read_seq: 0,
    last_message_seq: 0,
    last_event_seq: 0,
    can_send: true,
    hidden: false,
    pinned: false,
    muted: false,
  }
  let opened = false
  const coverPath = () => "/avatars/projects/" + projectId + "/" + randomUUID() + ".webp"
  const project = {
    id: projectId,
    name: "验收项目",
    description: "隔离项目",
    is_personal: false,
    avatar: coverPath(),
  }
  let coverReads = 0
  const brokenCover = Promise.withResolvers()
  let invalidCover = false
  function binary(req, res, path) {
    if (path !== project.avatar) return false
    assert.equal(req.method, "GET")
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    coverReads++
    if (invalidCover) brokenCover.resolve()
    res.setHeader("Content-Type", "image/webp")
    res.end(
      invalidCover
        ? Buffer.from("不是图片")
        : Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64"),
    )
    return true
  }
  const expiredImage = randomUUID()
  let projectVisible = true
  const creator = { id: first.id, name: first.name }
  const initial = {
    project_id: projectId,
    id: taskId,
    title: "任务窗口验收",
    description: "合成任务",
    priority: 2,
    status: "todo",
    labels: [],
    creator,
    assignee: { id: peer.id },
    created_at: now,
    updated_at: now,
  }
  const tasks = [initial, { ...initial, id: otherId, title: "另一任务" }],
    activities = []
  const commentStarted = Promise.withResolvers(),
    releaseComment = Promise.withResolvers()
  let denyTask = false,
    exitComments = 0
  let linked = false,
    failRefresh = false,
    bindCount = 0,
    creates = 0,
    lookups = 0,
    updates = 0,
    profileWrites = 0
  function handle(req, path, body) {
    const method = req.method
    if (path === "/conversations/direct") {
      assert.equal(body.user_id, peer.id)
      opened = true
      return { conversation: { id: direct.id } }
    }
    if (path === "/v2/sync/contacts")
      return {
        user_ids: [first.id, peer.id],
        joined_group_ids: [groupId],
        public_group_ids: [],
        app_ids: [appId],
        owned_app_ids: [appId],
      }
    if (path === "/v2/resolve/apps") {
      if (body.items.some((item) => item.id === appId && item.version === 1))
        return { apps: [], unchanged: [appId], removed: [], deferred: [] }
      return {
        apps: [
          {
            id: appId,
            name: app.name,
            description: app.description,
            creator_user_id: first.id,
            online: false,
            version: 1,
          },
        ],
        unchanged: [],
        removed: [],
        deferred: [],
      }
    }
    if (path === "/apps" && method === "GET") return { apps: [app] }
    if (path === "/apps/" + appId) {
      if (method === "GET") lookups++
      if (method === "PATCH") {
        updates++
        app.description = body.description
      }
      return { app, connection_secret: secret }
    }
    if (path === "/temporary-files/read-urls" && body.file_ids.includes(expiredImage))
      return { statusCode: 404, code: "not_found" }
    if (path === "/projects" && method === "GET")
      return { projects: projectVisible ? [project] : [], next_cursor: null }
    if (path === "/v2/sync/groups/" + groupId + "/projects") {
      if (failRefresh) {
        failRefresh = false
        return { statusCode: 503, code: "network" }
      }
      return { projects: linked ? [project] : [] }
    }
    if (path === "/conversations/" + groupId + "/projects/" + projectId) {
      bindCount++
      linked = method === "PUT"
      failRefresh = linked
      return { project_id: projectId }
    }
    const base = "/projects/" + projectId
    if (path === base && method === "GET")
      return projectVisible ? project : { statusCode: 403, code: "forbidden" }
    if (path === base + "/members")
      return {
        members: [
          { id: first.id, role: "owner", status: "active" },
          { id: peer.id, role: "member", status: "active" },
        ],
        next_cursor: null,
      }
    if (path === base + "/tasks") {
      if (method === "GET")
        return { tasks: denyTask ? tasks.filter((t) => t.id !== taskId) : tasks, next_cursor: null }
      assert.equal(method, "POST")
      creates++
      const task = { ...initial, ...body, id: randomUUID() }
      tasks.push(task)
      return task
    }
    const task = tasks.find((t) => path === base + "/tasks/" + t.id)
    if (task) {
      if (denyTask && task.id === taskId && method === "GET")
        return { statusCode: 403, code: "forbidden" }
      if (method === "DELETE") {
        tasks.splice(tasks.indexOf(task), 1)
        return { task_id: task.id }
      }
      if (method === "PATCH") Object.assign(task, body)
      return task
    }
    if (path === base + "/tasks/" + taskId + "/comments") {
      const activity = {
        id: randomUUID(),
        task_id: taskId,
        project_id: projectId,
        type: "commented",
        actor: creator,
        changes: [],
        created_at: now,
        content: body.content,
      }
      activities.push(activity)
      if (body.content === "退出等待样本") {
        exitComments++
        commentStarted.resolve()
        return releaseComment.promise.then(() => activity)
      }
      return activity
    }
    if (path.endsWith("/activities")) return { activities, next_cursor: null }
    return null
  }
  async function upload(req) {
    const form = await new Response(req, {
      headers: { "content-type": req.headers["content-type"] },
    }).formData()
    const file = form.get("file")
    assert.equal(file.type, "image/png")
    return { file: { id: randomUUID(), size_bytes: file.size } }
  }
  async function quitWithPendingWrite(electron, page, targetId) {
    const next = electron.waitForEvent("window", { timeout: 12000 })
    await page.evaluate(
      async (input) => {
        const { accountData, taskWindows } = window.desktop
        await accountData.listProjects(input.targetId)
        await accountData.listProjectTasks({ targetId: input.targetId, projectId: input.projectId })
        const opened = await taskWindows.open(input)
        if (!opened.ok) throw Error(opened.error.message)
      },
      { targetId, projectId, taskId },
    )
    const win = await next
    await win
      .locator("main")
      .getByText("任务窗口验收", { exact: true })
      .first()
      .waitFor({ timeout: 9000 })
    await win.evaluate(async () => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize()
      void bridge.accountData.addProjectTaskComment({ ...ctx, content: "退出等待样本" })
    })
    let timer
    try {
      await Promise.race([
        commentStarted.promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("任务写入未到达回环服务")), 8000)
        }),
      ])
      const closed = electron.waitForEvent("close", { timeout: 20000 })
      await electron.evaluate(({ app }) => app.quit())
      // 回执仍在服务端。退出已开始，旧窗口必须还在，但新写入必须被拒绝。
      const late = await page.evaluate(
        async (targetId) =>
          (
            await window.desktop.accountData.createProject({
              targetId,
              name: "过期提交",
              groupIds: [],
            })
          ).error?.code,
        targetId,
      )
      assert.equal(late, "closed")
      assert.ok(!win.isClosed())
      releaseComment.resolve()
      await closed
      assert.equal(exitComments, 1)
      console.log("通过：退出时等待已受理的任务评论，拒绝迟到的项目创建，原写入没有重放")
    } finally {
      clearTimeout(timer)
      releaseComment.resolve()
    }
  }
  async function verify(electron, page) {
    const button = (name, area = page) => area.getByRole("button", { name, exact: true })
    await button("用户菜单").click()
    await page.getByRole("menuitem", { name: "个人资料" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByPlaceholder("输入昵称").fill("回环昵称")
    await button("提交", dialog).click()
    await page.getByText("昵称已保存", { exact: true }).waitFor()
    assert.equal(profileWrites, 1)
    await page.keyboard.press("Escape")
    await button("通讯录").click()
    const list = page.getByLabel("通讯录列表")
    await list.getByRole("button", { name: /测试组织/ }).click()
    const contact = list.getByRole("button").filter({ hasText: peer.name })
    // 重启后已有资料版本，不允许等点击详情或收到第一条实时通知才显示状态。
    await contact.getByText("离线", { exact: true }).waitFor()
    await list.getByText(peer.name, { exact: true }).click()
    console.log("通过：重开已有资料的通讯录，在点击和实时推送之前已得到联系人在线状态")
    presence(true)
    await contact.getByText("在线", { exact: true }).waitFor()
    await page.getByText("在线", { exact: true }).last().waitFor()
    presence(false)
    await contact.getByText("离线", { exact: true }).waitFor()
    await page.getByText("离线", { exact: true }).last().waitFor()
    await button("发消息").click()
    await page.getByRole("heading", { name: "目录私聊", exact: true }).waitFor()
    await button("通讯录").click()
    await list.getByRole("button", { name: /我加入的群组/ }).click()
    await list.getByText("只读联调群", { exact: true }).click()
    await button("发消息").click()
    await button("对话设置").click()
    await dialog.getByText("群主", { exact: true }).first().waitFor()
    await dialog.getByLabel("对话置顶").waitFor()
    await page.keyboard.press("Escape")
    await button("通讯录").click()
    await list.getByRole("button", { name: /我的应用/ }).click()
    await list.getByText(app.name, { exact: true }).waitFor()
    await list.getByLabel("离线").first().waitFor()
    console.log("通过：通讯录列表和详情随同一 SDK 连接实时切换在线状态，应用使用资料状态")
    await list.getByText(app.name, { exact: true }).click()
    await button("修改资料").click()
    await button("查看连接密钥").waitFor()
    assert.equal(lookups, 0)
    await button("查看连接密钥").click()
    await dialog.getByRole("heading", { name: "应用连接密钥" }).waitFor()
    assert.ok((await dialog.locator("code").textContent()) === secret, "连接密钥仅限明确查看")
    await page.keyboard.press("Escape")
    await page.getByRole("dialog", { name: "应用连接密钥" }).waitFor({ state: "hidden" })
    await page.getByLabel("应用说明").fill("更新后的合成说明")
    await button("保存应用").click()
    await page.getByText("已保存", { exact: true }).first().waitFor()
    assert.equal(updates, 1)
    assert.ok(!(await page.locator("body").innerText()).includes(secret))
    console.log("通过：个人昵称、用户目录、群主与成员、应用目录、显式查看凭据和应用修改")
    await button("更多操作", page.locator("aside").filter({ has: list })).click()
    await page.getByRole("menuitem", { name: "创建应用", exact: true }).click()
    const createApp = page.getByRole("dialog", { name: "创建应用", exact: true })
    const submitApp = button("创建应用", createApp)
    await button("上传应用头像", createApp).waitFor()
    assert.ok(await submitApp.isDisabled())
    assert.ok(await createApp.getByRole("radio", { name: "仅我自己" }).isChecked())
    await createApp.getByLabel("应用名称").fill("回环应用")
    await createApp.getByLabel("应用描述").fill("只验证表单")
    await createApp.getByRole("radio", { name: "部分用户" }).click()
    assert.ok(await submitApp.isDisabled())
    await createApp.getByLabel("选择可访问用户").fill(peer.name)
    await createApp.getByRole("option").first().click()
    await createApp.getByText("已选择 1 名用户").waitFor()
    assert.ok(await submitApp.isEnabled())
    await button("取消", createApp).click()
    await createApp.waitFor({ state: "hidden" })
    console.log("通过：创建应用使用原有头像入口、访问范围单选、用户搜索与取消交互")
    await button("项目管理").click()
    const projectRow = page
      .getByRole("navigation", { name: "项目列表" })
      .getByRole("button", { name: /验收项目/ })
    const refreshProjects = async () => {
      await page.locator("aside").getByRole("button", { name: "更多操作", exact: true }).click()
      await page.getByRole("menuitem", { name: "刷新", exact: true }).click()
    }
    await page.getByText("选择一个项目查看任务").waitFor()
    await projectRow.click()
    await page.getByText("任务窗口验收", { exact: true }).first().waitFor()
    const cover = page.getByRole("button", { name: /验收项目/ }).locator("img")
    await cover.evaluate((img) => img.decode())
    assert.match(await cover.getAttribute("src"), /^data:image[/]webp;base64,/)
    assert.equal(coverReads, 1)
    invalidCover = true
    project.avatar = coverPath()
    await refreshProjects()
    // 刷新时旧列表会先卸载，旧图消失不代表替换请求已到达。
    await projectRow.waitFor()
    let coverTimer
    try {
      await Promise.race([
        brokenCover.promise,
        new Promise((_, reject) => {
          coverTimer = setTimeout(() => reject(Error("未请求更新后的封面")), 9000)
        }),
      ])
    } finally {
      clearTimeout(coverTimer)
    }
    await cover.waitFor({ state: "detached" })
    assert.equal(coverReads, 2)
    invalidCover = false
    project.avatar = coverPath()
    await refreshProjects()
    await cover.evaluate((img) => img.decode())
    assert.equal(coverReads, 3)
    console.log("通过：项目封面从授权快照加载，不发送凭据，损坏图片回退且换图后恢复")
    await projectRow.click({ button: "right" })
    await page.getByRole("menuitem", { name: "管理关联群聊" }).click()
    await page.getByLabel("群聊关联").selectOption(groupId)
    await button("关联群聊").click()
    await page.getByText(/无法读取群关联/).waitFor()
    assert.equal(bindCount, 1)
    assert.ok(linked)
    await button("刷新关联").click()
    await button("解除关联").waitFor()
    assert.equal(bindCount, 1)
    await button("解除关联").click()
    await button("关联群聊").waitFor()
    assert.equal(bindCount, 2)
    await page.keyboard.press("Escape")
    console.log("通过：群关联已成功但刷新失败，重新读取后未重放写请求")
    async function open(trigger) {
      const wait = electron.waitForEvent("window", { timeout: 12000 })
      await trigger.click()
      const win = await wait
      win.setDefaultTimeout(9000)
      await win.waitForFunction(() => !!window.taskWindow)
      return win
    }
    let panel = await open(button("在新窗口中打开项目任务"))
    let task = await open(panel.getByText("任务窗口验收", { exact: true }).first())
    await task.locator("main").getByText("任务窗口验收", { exact: true }).first().waitFor()
    const checked = await task.evaluate(async (other) => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize(),
        api = bridge.accountData
      const bad = await api.getProjectTask({ ...ctx, taskId: other })
      const denied = await api.sendRichMessage({
        targetId: ctx.targetId,
        conversationId: other,
        body: { type: "entity_card", entityType: "task", entityId: other },
      })
      const image = await api.readProjectTaskImage({ ...ctx, fileId: other })
      const added = await api.addProjectTaskComment({ ...ctx, content: "窗口内的评论" })
      const history = await api.listProjectTaskActivities(ctx)
      const updated = await api.updateProjectTask({ ...ctx, priority: 1 })
      await bridge.notifyChanged()
      return {
        chat: !!window.desktop?.writer || !!window.desktop?.sdkOffice,
        denied: !bad.ok && !denied.ok && !image.ok,
        added: added.ok,
        read: history.ok && history.data.items.some((row) => row.content === "窗口内的评论"),
        changed: updated.ok && updated.data.priority === 1,
      }
    }, otherId)
    assert.deepEqual(checked, { chat: false, denied: true, added: true, read: true, changed: true })
    const bytes = [
      ...Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    ]
    const result = await task.evaluate(async (bytes) => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize(),
        api = bridge.accountData
      const upload = await api.uploadProjectTaskImage({
        ...ctx,
        bytes: new Uint8Array(bytes).buffer,
        name: "合成图.png",
        contentType: "image/png",
      })
      if (!upload.ok) return upload.error.code
      const read = await api.readProjectTaskImage({ ...ctx, fileId: upload.data.fileId })
      if (!read.ok || !read.data.url.startsWith("data:image/png;base64,")) return false
      const set = await api.updateProjectTask({
        ...ctx,
        description: "![样本](attachment:" + upload.data.fileId + ")",
      })
      const clear = await api.updateProjectTask({ ...ctx, description: "不再引用图片" })
      const stale = await api.readProjectTaskImage({ ...ctx, fileId: upload.data.fileId })
      return set.ok && clear.ok && !stale.ok && stale.error.code === "forbidden"
    }, bytes)
    assert.equal(result, true)
    const shared = await task.evaluate(async (conversationId) => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize()
      const result = await bridge.accountData.sendRichMessage({
        targetId: ctx.targetId,
        conversationId,
        body: { type: "entity_card", entityType: "task", entityId: ctx.taskId },
      })
      return result.ok
    }, groupId)
    assert.ok(shared, "允许在当前任务上下文分享此任务卡片")
    await panel.bringToFront()
    const create = await open(button("创建任务", panel))
    await create.locator('input[maxlength="240"]').fill("窗口新建任务")
    const closed = create.waitForEvent("close")
    await button("创建任务", create).click()
    await closed
    await panel.getByText("窗口新建任务", { exact: true }).first().waitFor()
    assert.equal(creates, 1)
    const justCreated = tasks.find((item) => item.title === "窗口新建任务")
    assert.ok(justCreated)
    const deleting = await open(panel.getByText(justCreated.title, { exact: true }).first())
    await deleting.locator("main").getByText(justCreated.title, { exact: true }).first().waitFor()
    const deleted = await deleting.evaluate(async () => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize()
      const result = await bridge.accountData.deleteProjectTask(ctx)
      if (!result.ok || result.data !== ctx.taskId) return false
      await bridge.notifyChanged()
      const stale = await bridge.accountData.getProjectTask(ctx)
      return !stale.ok && stale.error.code === "forbidden"
    })
    assert.equal(deleted, true)
    await deleting.close()
    await panel.getByText(justCreated.title, { exact: true }).first().waitFor({ state: "hidden" })
    const reopen = await panel.evaluate(async (taskId) => {
      const ctx = await window.taskWindow.initialize()
      const result = await window.desktop.taskWindows.open({
        targetId: ctx.targetId,
        projectId: ctx.projectId,
        taskId,
      })
      return result.error?.code
    }, justCreated.id)
    assert.equal(reopen, "forbidden")
    assert.ok(!panel.isClosed() && !task.isClosed())
    console.log("通过：删除窗收到成功回执，旧任务立即失权，刷新后不可重开且相邻窗口保留")
    const other = await open(panel.getByText("另一任务", { exact: true }).first())
    await other.locator("main").getByText("另一任务", { exact: true }).first().waitFor()
    initial.description = "![过期图片](attachment:" + expiredImage + ")"
    const expired = await task.evaluate(async (fileId) => {
      const bridge = window.taskWindow,
        ctx = await bridge.initialize()
      const task = await bridge.accountData.getProjectTask(ctx)
      if (!task.ok) return task.error.code
      const result = await bridge.accountData.readProjectTaskImage({ ...ctx, fileId })
      return result.error?.code
    }, expiredImage)
    assert.equal(expired, "not_found")
    assert.ok(!panel.isClosed() && !task.isClosed() && !other.isClosed())
    const revoked = task.waitForEvent("close")
    denyTask = true
    await task
      .evaluate(async () => {
        const bridge = window.taskWindow
        await bridge.accountData.getProjectTask(await bridge.initialize())
      })
      .catch(() => {})
    await revoked
    assert.ok(!panel.isClosed() && !other.isClosed())
    await panel.getByText("任务窗口验收", { exact: true }).first().waitFor({ state: "hidden" })
    console.log("通过：过期附件不关闭窗口，任务失权只关闭对应详情，保留同项目面板与其他任务")
    await page.bringToFront()
    projectVisible = false
    const removed = Promise.all([panel.waitForEvent("close"), other.waitForEvent("close")])
    await refreshProjects()
    await removed
    await page.getByText("暂无项目", { exact: true }).waitFor()
    console.log("通过：刷新确认项目被移除后，主界面清除项目，对应面板与任务窗同步关闭")
    projectVisible = true
    denyTask = false
    initial.description = "合成任务"
    await refreshProjects()
    await projectRow.click()
    await page.getByText("任务窗口验收", { exact: true }).first().waitFor()
    panel = await open(button("在新窗口中打开项目任务"))
    task = await open(panel.getByText("任务窗口验收", { exact: true }).first())
    await task.locator("main").getByText("任务窗口验收", { exact: true }).first().waitFor()
    console.log(
      "通过：独立项目窗与任务详情、跨任务拒绝、评论和活动、更新、图片上传与读取、创建通知",
    )
    // Playwright 的页面聚焦不等于窗口管理器的前台焦点。仅隐藏测试子窗，保留实例验收换号销毁。
    for (const win of [task, panel])
      await (await electron.browserWindow(win)).evaluate((w) => w.hide())
    await (
      await electron.browserWindow(page)
    ).evaluate((win) => {
      win.show()
      win.focus()
    })
    await page.bringToFront()
    await page
      .getByRole("navigation", { name: "主导航" })
      .getByRole("button", { name: /^聊天/ })
      .click()
    return [panel, task]
  }
  return {
    binary,
    handle,
    upload,
    quitWithPendingWrite,
    verify,
    states: () => (opened ? [direct] : []),
    saveProfile(body) {
      profileWrites++
      first.nickname = body.nickname
      return { user: first }
    },
  }
}
