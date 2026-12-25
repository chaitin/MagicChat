import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const source = (path: string) => readFile(new URL(`../src/${path}`, import.meta.url), "utf8")

test("表单、录音和图标按钮保留原生按压反馈与无障碍状态", async () => {
  const formButton = await source("components/forms/app-button.tsx")
  assert.match(formButton, /<Pressable[\s\S]*?accessibilityRole="button"[\s\S]*?disabled=\{disabled\}[\s\S]*?onPress=\{onPress\}/)
  assert.match(formButton, /pressed \? palette\.backgroundPress : palette\.background/)
  assert.match(formButton, /pressed \? palette\.borderColorPress : palette\.borderColor/)
  assert.match(formButton, /light: \{[\s\S]*?gray: \{ color: "hsla\(0, 0%, 13%, 1\)"/)
  assert.match(formButton, /dark: \{[\s\S]*?gray: \{ color: "hsla\(0, 0%, 93%, 1\)"/)
  assert.match(formButton, /flexGrow: grow/)

  const voiceRecord = await source("features/conversation/voice/voice-record-button.tsx")
  assert.match(voiceRecord, /<Pressable[\s\S]*?onPressIn=\{onPressIn\}[\s\S]*?onPressOut=\{onPressOut\}[\s\S]*?pressRetentionOffset=/)
  const iconButton = await source("components/buttons/native-icon-button.tsx")
  assert.match(iconButton, /onLongPress=\{onLongPress\}/)
  assert.match(iconButton, /accessibilityState=\{\{ disabled \}\}/)
  assert.match(iconButton, /colorScheme === "dark" \? colors\.background5 : colors\.background1/)
})

test("紧凑图标按钮在正常、按下和禁用时使用对应的 XGUI 主题色", async () => {
  const button = await source("components/buttons/compact-icon-button.tsx")
  assert.match(button, /disabled\s*\? colors\.textPlaceholder/)
  assert.match(button, /iconColor \?\?\s*\(pressed/)
  assert.match(button, /colorScheme === "dark"\s*\? colors\.brand2\s*: colors\.brand1\s*: colors\.brand5/)
  assert.match(button, /opacity=\{iconColor && pressed \? 0\.5 : 1\}/)
})
