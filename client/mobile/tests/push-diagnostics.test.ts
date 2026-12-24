import assert from "node:assert/strict"
import test from "node:test"
import {
  describePushJob,
  getPushRegistrationDiagnostic,
  subscribePushRegistrationDiagnostic,
  updatePushRegistrationDiagnostic,
  waitForPushDevice,
} from "../src/notifications/push-diagnostics.ts"
import type { PushAccountIdentity } from "../src/notifications/push-types.ts"

const identity: PushAccountIdentity = {
  accountId: "account",
  generation: 1,
  target: { id: "server", url: "https://server.test", userId: "user" },
}

test("设备Token获取有超时并可恢复，避免永远处于开启中", async () => {
  await assert.rejects(
    waitForPushDevice(new Promise(() => {}), 1),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "push_device_token_timeout",
  )
  assert.equal(
    await waitForPushDevice(Promise.resolve("device"), 100),
    "device",
  )
})

test("注册诊断按阶段更新，只记录状态与错误类别，不记录凭据", () => {
  let updates = 0
  const unsubscribe = subscribePushRegistrationDiagnostic(() => updates++)
  updatePushRegistrationDiagnostic(identity, "device_token")
  assert.equal(getPushRegistrationDiagnostic().stage, "device_token")
  updatePushRegistrationDiagnostic(
    identity,
    "device_token",
    "failed",
    "push_device_token_timeout",
  )
  assert.equal(getPushRegistrationDiagnostic().status, "failed")
  updatePushRegistrationDiagnostic(identity, "private_server", "registered")
  assert.equal(getPushRegistrationDiagnostic().code, null)
  assert.equal(updates, 3)
  unsubscribe()
  updatePushRegistrationDiagnostic(identity, "permission")
  assert.equal(updates, 3)
  assert.deepEqual(Object.keys(getPushRegistrationDiagnostic()).sort(), [
    "accountId",
    "code",
    "generation",
    "stage",
    "status",
  ])
})

test("诊断区分策略跳过、网关接收和厂商受理，不能误称手机已送达", () => {
  assert.equal(describePushJob("suppressed", "already_read"), "已读，不再推送")
  assert.match(describePushJob("suppressed", "mobile_foreground"), /本机前台/)
  assert.match(describePushJob("suppressed", "desktop_active"), /电脑活跃/)
  assert.equal(describePushJob("sent"), "推送网关已接收")
  assert.match(describePushJob("accepted"), /不是手机送达回执/)
  assert.match(describePushJob("failed", "BadDeviceToken"), /BadDeviceToken/)
  assert.equal(describePushJob(), "暂无推送任务")
})
