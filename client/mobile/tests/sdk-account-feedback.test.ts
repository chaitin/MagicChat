import assert from "node:assert/strict"
import test from "node:test"
import { accountFeedback, initialFeedback } from "../src/application/session/account-feedback.ts"

test("重登提示保留至新实例交接，不能把旧账号的恢复授权带给下一账号", () => {
  const reauth = { serverId: "a", url: "https://example.test", email: "a@example.test" }
  const started = accountFeedback({ ...initialFeedback, automatic: true }, { kind: "started" })
  const closed = accountFeedback(started, { kind: "closed", reauth, status: "" })
  const inactive = accountFeedback(closed, { kind: "unbound" })
  assert.equal(inactive.automatic, false)
  assert.deepEqual(inactive.reauth, reauth)
  assert.equal(inactive.busy, true)
  assert.equal(accountFeedback(inactive, { kind: "bound" }).reauth, undefined)
})

test("普通操作失败不取消授权；注销已清除授权后即使回执不明也不自动重登", () => {
  const active = { ...initialFeedback, automatic: true }
  const failed = { kind: "failed", status: "结果未确认" } as const
  assert.equal(accountFeedback(active, failed).automatic, true)
  const disabled = accountFeedback(active, { ...failed, disableAuto: true })
  assert.equal(disabled.automatic, false)
  assert.equal(disabled.status, failed.status)
})
