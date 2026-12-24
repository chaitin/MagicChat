import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const controls = readFileSync(
  new URL("../src/features/conversation-details/direct-controls.tsx", import.meta.url),
  "utf8",
)

test("私聊黑名单先确认，查询和提交时禁用，状态未确认时提供重新查询", () => {
  assert.match(controls, /disabled=\{pending \|\| blocked === undefined\}/)
  assert.match(controls, /onValueChange=\{setConfirm\}/)
  assert.match(controls, /加入黑名单？/)
  assert.match(controls, /解除黑名单？/)
  assert.match(controls, /重新查询黑名单/)
  assert.match(controls, /将无法再向你发送私聊消息，你仍可向对方发送消息/)
})
