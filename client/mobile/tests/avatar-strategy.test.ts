import assert from "node:assert/strict"
import test from "node:test"

import { getAvatarFallbackColor, getAvatarFallbackIconSize } from "@/components/avatar/avatar-strategy"

test("无图时应用、群、用户和项目各自使用原来的图标底色", () => {
  const types = ["app", "group", "user", "project"] as const
  assert.deepEqual(types.map(getAvatarFallbackColor), ["blue", "yellow", "indigo", "orange"])
})

test("默认图标适配话题来源小头像、通讯录和大头像", () => {
  assert.equal(getAvatarFallbackIconSize(12), 8)
  assert.equal(getAvatarFallbackIconSize(44), 26)
  assert.equal(getAvatarFallbackIconSize(96), 32)
})
