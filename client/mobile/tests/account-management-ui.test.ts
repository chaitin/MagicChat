import assert from "node:assert/strict"
import test from "node:test"
import { accountItems } from "@/features/accounts/sdk-account-items"
import { parseServerManagementMode } from "@/features/accounts/account-management-model"

test("SDK 账号列表将当前身份置顶，重名跨服账号不共享头像和无障碍状态", () => {
  const rows = ["a", "b"].map((id) => ({
    key: id.repeat(64),
    userId: "one",
    serverId: id,
    serverUrl: "https://" + id + ".invalid",
    lastUsedAt: 1,
    user: { id: "one", avatar: "", name: "测试", nickname: "", email: "tester@example.test" },
  }))
  const list = accountItems(rows, rows[1].key)
  assert.deepEqual(
    list.map((r) => r.accountId),
    [rows[1].key, rows[0].key],
  )
  assert.equal(list[0].accessibilityLabel, "tester@example.test，当前账号")
  assert.equal(list[1].accessibilityLabel, "tester@example.test，可切换")
  assert.notEqual(list[0].target.id, list[1].target.id)
  assert.equal(rows[0].serverId, "a")
})

test("添加账号和管理服务器入口不接受旧版重认证参数", () => {
  assert.equal(parseServerManagementMode("add-account"), "add-account")
  assert.equal(parseServerManagementMode("manage"), "manage")
  for (const mode of [undefined, "reauth", "unknown"])
    assert.equal(parseServerManagementMode(mode), "default")
})
