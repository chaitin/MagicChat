import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const loginFormUrl = new URL(
  "../src/features/auth/sdk-login-form.tsx",
  import.meta.url
)
const loginScreenUrl = new URL(
  "../src/app/login.tsx",
  import.meta.url
)

test("登录操作保持键盘和输入焦点", async () => {
  const [formSource, screenSource] = await Promise.all([
    readFile(loginFormUrl, "utf8"),
    readFile(new URL("../src/features/auth/login-view.tsx", import.meta.url), "utf8"),
  ])

  assert.match(
    screenSource,
    /<KeyboardAwareScreen[\s\S]*?keyboardShouldPersistTaps="always"/
  )
  assert.match(formSource, /areInputsUnavailable=\{busy\}/)
  assert.match(formSource, /signingIn=\{busy && operation === "login"\}/)
  const fields = await readFile(new URL("../src/features/auth/login-form-fields.tsx", import.meta.url), "utf8")
  assert.equal(fields.match(/submitBehavior="submit"/g)?.length, 2)
})

test("登录安装激活成功后直接进入消息页", async () => {
  const screenSource = await readFile(loginScreenUrl, "utf8")

  assert.match(screenSource, /sdk\.session && mode !== "add-account"[\s\S]*?<Redirect href="\/messages"/)
  assert.doesNotMatch(screenSource, /runLoginBootstrap|beginSignIn|commitSignIn/)
})
