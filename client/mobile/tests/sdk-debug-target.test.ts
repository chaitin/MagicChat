import assert from "node:assert/strict"
import { test } from "node:test"
import { accountTarget, sdkServerTarget, savedForTarget } from "../src/adapters/sdk/target.ts"
import { sdkFailureMessage } from "../src/adapters/sdk/failure.ts"

test("调试登录区分服务端会话、身份校验和原生初始化，且不显示原始错误", () => {
  assert.match(
    sdkFailureMessage({ loginStage: "missing_session", code: "invalid_session" }),
    /未返回原生会话/,
  )
  assert.match(sdkFailureMessage({ loginStage: "session", code: "invalid_session" }), /格式不正确/)
  assert.match(sdkFailureMessage({ loginStage: "identity", code: "unauthorized" }), /本人身份复核/)
  const identity = (responseIssue: string) =>
    sdkFailureMessage({ code: "bad_response", loginStage: "identity", responseIssue })
  assert.match(identity("me_id"), /本人资料中的用户 ID/)
  assert.match(identity("login_id"), /登录响应中的用户 ID/)
  assert.match(identity("json"), /有效 JSON/)
  assert.doesNotMatch(identity("private-value"), /private/)
  assert.match(sdkFailureMessage(Error("mobile_open_failed")), /原生引擎初始化/)
  const error = Object.assign(Error("test-private"), { code: "private_server_value", loginStage: "request" })
  assert.doesNotMatch(sdkFailureMessage(error), /private/)
})

test("产品模式按原始服务器标识绑定，不接受调试前缀或同址的测试账号", () => {
  const server = { id: "one", url: "https://EXAMPLE.test/" }
  const release = accountTarget(server, true),
    debug = accountTarget(server, false)
  assert.equal(release.serverId, server.id)
  assert.deepEqual(savedForTarget([debug, release], release), [release])
  assert.throws(() => accountTarget({ ...server, id: debug.serverId }, true), /invalid_server/)
})

test("调试恢复排除正式账号和同 ID 的旧服务器", () => {
  const target = sdkServerTarget({ id: "one", url: "https://EXAMPLE.test/" })
  const current = { ...target, serverUrl: "https://example.test", key: "a" }
  assert.deepEqual(
    savedForTarget(
      [{ ...current, serverId: "one" }, { ...current, serverUrl: "https://old.example.test" }, current],
      target,
    ),
    [current],
  )
  for (const url of ["http://example.test", "https://user@example.test", "https://example.test?test=1"]) {
    assert.throws(() => sdkServerTarget({ id: "one", url }))
  }
})
