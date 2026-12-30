import assert from "node:assert/strict"
import test from "node:test"
import { accountFeedback, initialFeedback } from "../src/application/session/account-feedback.ts"

test("重登提示保留至新实例交接，进入新账号时清除旧提示", () => {
  const reauth = { serverId: "a", url: "https://example.test", email: "a@example.test" }
  const started = accountFeedback(initialFeedback, { kind: "started" })
  const closed = accountFeedback(started, { kind: "closed", reauth, status: "" })
  const inactive = accountFeedback(closed, { kind: "finished" })
  assert.deepEqual(inactive.reauth, reauth)
  assert.equal(inactive.busy, false)
  assert.equal(accountFeedback(inactive, { kind: "bound" }).reauth, undefined)
})

test("操作结束后保留失败提示，重试时清除", () => {
  const failed = accountFeedback(initialFeedback, { kind: "failed", status: "结果未确认" })
  const finished = accountFeedback(failed, { kind: "finished" })
  assert.equal(finished.status, "结果未确认")
  assert.equal(accountFeedback(finished, { kind: "started" }).status, "")
})
