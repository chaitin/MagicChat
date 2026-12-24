import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import { normalizeDeactivationCode } from "@/features/me/account-deactivation-model"

const root = new URL("../", import.meta.url)

async function source(path: string) {
  return readFile(new URL(path, root), "utf8")
}

test("注销验证码只保留 8 位数字", () => {
  assert.equal(normalizeDeactivationCode("12a34-567890"), "12345678")
})

test("个人信息注销入口独立居中红色且 ActionSheet 延迟导航", async () => {
  const profile = await source("src/features/me/profile-view.tsx")
  assert.match(profile, /<XGUIList size="large">\s*<XGUIListItem centerContent destructive/)
  assert.match(profile, /setDeactivationSheetOpen\(true\).*title="注销账号"/)
  assert.match(profile, /deferUntilClosed: true, destructive: true, label: "继续注销"/)
  assert.match(profile, /注销后账号将无法登录，无法自行恢复；如需恢复请联系管理员。/)
})
