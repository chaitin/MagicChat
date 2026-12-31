// 只比较当前会话最新窗口里已经交付的确认行；不把待发、话题原文或序号空洞算作消息。
type TailPage = { messages: readonly { sendStatus: string; seq?: number }[] }
type TailClient<Page> = {
  state: { current(): { online: boolean; lifecycle: string; connection: string } }
  messages: {
    list(
      query: { conversationId: string; localOnly: true; limit: number },
      options: { signal: AbortSignal },
    ): Promise<Page>
  }
  sync(
    scope: { conversationIds: string[] },
    options: { signal: AbortSignal },
  ): Promise<{ failed: unknown[] }>
}

export function createMessageTail<Page extends TailPage>(
  client: TailClient<Page>,
  conversationId: string,
  limit: () => number,
  deliver: (page: Page) => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  let head = 0,
    shown = -1,
    checked = 0,
    retry = 0,
    nextSync = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false,
    wake = false

  function schedule() {
    if (signal.aborted || shown < 0 || running || timer !== undefined) return
    if (!wake && head <= Math.max(shown, checked)) return
    // 正常收信先交给消息订阅。连续的摘要变更不能无限推迟首轮检查。
    timer = setTimeout(check, Math.max(wake ? 0 : 500, nextSync - Date.now()))
  }
  async function local() {
    const page = await client.messages.list(
      { conversationId, localOnly: true, limit: limit() },
      { signal },
    )
    if (signal.aborted) return
    const end = page.messages.reduce(
      (n, row) => (row.sendStatus === "sent" ? Math.max(n, row.seq ?? 0) : n),
      0,
    )
    if (end > shown) {
      shown = end
      deliver(page)
    }
  }
  async function check() {
    timer = undefined
    const force = wake
    wake = false
    if (signal.aborted || (!force && head <= Math.max(shown, checked))) return
    running = true
    const target = head
    try {
      await local()
      if (signal.aborted || (!force && shown >= target)) return
      const state = client.state.current()
      if (!state.online || state.lifecycle !== "active" || state.connection !== "ready") {
        checked = target // 恢复时由 SDK 的重连同步接管。
        return
      }
      nextSync = Date.now() + 3000
      const report = await client.sync({ conversationIds: [conversationId] }, { signal })
      if (signal.aborted) return
      if (report.failed.length) throw Error("sync_incomplete")
      if (force || shown < target) await local()
      checked = target // 服务端允许稀疏序号；同一水位只校准一次。
    } catch {
      // 短暂失败允许重试一次。撤权和页面销毁通过 close 取消，不重新打开窗口。
      if (retry === target) checked = target
      retry = target
      nextSync = Date.now() + 3000
    } finally {
      running = false
      schedule()
    }
  }
  return {
    update(lastSeq: number, deliveredSeq: number) {
      head = lastSeq
      shown = deliveredSeq
      schedule()
    },
    resume() {
      if (running) return
      wake = true
      schedule()
    },
    close() {
      clearTimeout(timer)
      controller.abort()
    },
  }
}
