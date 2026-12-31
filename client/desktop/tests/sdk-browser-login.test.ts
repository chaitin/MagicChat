import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { authorizeInBrowser } from "../src/main/auth/browser-login.ts"

const server = "https://chat.example.test/base"
const startUrl = server + "/api/client/auth/third-party/sso/desktop/start"
const callbackUrl = new URL("/init?desktop-auth=complete", server).href
function begin(controller = new AbortController()) {
  let opened!: (url: URL) => void
  const page = new Promise<URL>((resolve) => {
    opened = resolve
  })
  const code = randomBytes(32).toString("base64url")
  let calls = 0
  const result = authorizeInBrowser(
    server,
    "sso",
    {
      startUrl,
      async redeem(received, verifier) {
        calls++
        const url = await page
        assert.equal(received, code)
        assert.equal(
          url.searchParams.get("code_challenge"),
          createHash("sha256").update(verifier).digest("base64url"),
        )
        assert.ok(!url.href.includes(verifier))
        return { callbackUrl, token: "temporary" }
      },
    },
    controller.signal,
    async (url) => opened(new URL(url)),
  )
  const callback = page.then((url) => {
    const target = new URL("http://127.0.0.1:" + url.searchParams.get("port") + "/oauth/callback")
    target.searchParams.set("state", url.searchParams.get("state")!)
    target.searchParams.set("code", code)
    return target
  })
  return { controller, callback, result, calls: () => calls }
}

test("监听建立前关闭窗口不会迟到唤起浏览器", async () => {
  const controller = new AbortController()
  let opens = 0
  const job = authorizeInBrowser(
    server,
    "sso",
    { startUrl, redeem: async () => assert.fail() },
    controller.signal,
    async () => {
      opens++
    },
  )
  controller.abort()
  await assert.rejects(job, { code: "cancelled" })
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(opens, 0)
})

test("系统浏览器：只有本次回调能兑换一次，页面不回显授权码或会话", async (t) => {
  const trial = begin()
  t.after(() => trial.controller.abort())
  const url = await trial.callback
  const wrong = new URL(url)
  wrong.searchParams.set("state", "other")
  assert.equal((await fetch(wrong)).status, 400)
  assert.equal((await fetch(url, { method: "POST" })).status, 404)
  assert.equal((await fetch(url.href + "&code=other")).status, 400)
  assert.equal(trial.calls(), 0)
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("cache-control"), "no-store")
  const html = await response.text()
  assert.ok(!html.includes(url.searchParams.get("code")!) && !html.includes("temporary"))
  assert.equal((await trial.result).callbackUrl, callbackUrl)
  await assert.rejects(fetch(url))
  assert.equal(trial.calls(), 1)
})

test("系统浏览器：取消、超时信号和授权拒绝都关闭回调，不能复用旧请求", async () => {
  for (const deny of [true, false]) {
    const trial = begin()
    const url = await trial.callback
    const rejected = assert.rejects(trial.result, { code: "cancelled" })
    if (deny) {
      url.searchParams.delete("code")
      url.searchParams.set("error", "access_denied")
      await fetch(url)
    } else trial.controller.abort()
    await rejected
    await assert.rejects(fetch(url))
    assert.equal(trial.calls(), 0)
  }
})

test("系统浏览器：仅允许当前服务器、当前授权方的固定地址；打开失败及时退出", async () => {
  const signal = new AbortController().signal
  const redeem = async () => assert.fail()
  for (const bad of [
    startUrl + "?other=1",
    startUrl.replace("sso", "other"),
    startUrl.replace("chat.", "other."),
  ])
    assert.throws(
      () =>
        authorizeInBrowser(server, "sso", { startUrl: bad, redeem }, signal, async () =>
          assert.fail(),
        ),
      { code: "invalid_callback" },
    )
  await assert.rejects(
    authorizeInBrowser(server, "sso", { startUrl, redeem }, signal, async () => {
      throw Error("unavailable")
    }),
    { code: "third_party_unavailable" },
  )
})
