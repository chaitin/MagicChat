import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const controller = await readFile(
  new URL("../src/features/auth/sdk-login-form.tsx", import.meta.url),
  "utf8"
)

const loginForm = await readFile(new URL("../src/features/auth/login-form-fields.tsx", import.meta.url), "utf8")

test("登录前必须主动同意用户协议和隐私政策", () => {
  assert.match(loginForm, /accessibilityRole="checkbox"/)
  assert.match(loginForm, /accessibilityState=\{\{ checked: accepted \}\}/)
  assert.match(loginForm, /<AppIcon icon=\{CheckIcon\} color=\{colors\.textOnColor\} size=\{11\}/)
  assert.match(loginForm, /legalConsent: \{\s*alignItems: "center"/)
  assert.doesNotMatch(loginForm, />✓<|legalCheckmark/)
  assert.match(loginForm, /我已阅读并同意/)
  assert.match(loginForm, /https:\/\/jiying\.chat\/user-agreement\//)
  assert.match(loginForm, /https:\/\/jiying\.chat\/privacy-policy\//)
  assert.match(
    controller,
    /if \(!accepted\) \{[\s\S]*?message: "请先阅读并同意用户协议和隐私政策"[\s\S]*?modal: false[\s\S]*?type: "text"/
  )
  assert.match(
    loginForm,
    /showDisabledAppearance=\{!legalConsentAccepted\}/
  )
})

test("仅因协议未同意时登录按钮保留禁用外观但可以提示", () => {
  assert.match(
    controller,
    /isSignInDisabled=\{!canLogin \|\| connectionFailed\}/
  )
  assert.match(
    loginForm,
    /showDisabledAppearance && !disabled[\s\S]*?backgroundColor: colors\.foreground5/
  )
})
