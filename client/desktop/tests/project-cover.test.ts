import { test } from "node:test"
import assert from "node:assert/strict"
import { readProjectCover } from "../src/main/business/project-cover.ts"

test("项目封面仅接受项目所属的公开图片，隔离回环、禁止重定向和凭据，校验体积与文件头", async (t) => {
  const id = crypto.randomUUID()
  const local = "http://127.0.0.1"
  const path = "/avatars/projects/" + id + "/" + crypto.randomUUID() + ".webp"
  const image = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64")
  const controller = new AbortController()
  const load = (avatar = path, base = local) =>
    readProjectCover(base, id, avatar, controller.signal)
  let data = image,
    type = "image/webp"
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async (_endpoint: unknown, options: RequestInit) => {
      assert.equal(options.credentials, "omit")
      assert.equal(options.headers, undefined)
      assert.equal(options.redirect, "error")
      assert.equal(options.referrerPolicy, "no-referrer")
      assert.ok(options.signal instanceof AbortSignal)
      return new Response(data, { headers: { "Content-Type": type } })
    },
  )
  for (const url of [
    path.replace(id, crypto.randomUUID()),
    path + "?token=private",
    path + "#x",
    "/other/.." + path,
    "/%2e%2e" + path,
    "https://cdn.example.test/assets/avatars/projects/a.webp",
    "/api/client/me",
    "file://" + path,
    "http://user@127.0.0.1" + path,
    "http://127.0.0.1:9000" + path,
    "https://cdn.example.test" + path,
  ]) {
    await assert.rejects(load(url))
  }
  assert.equal(mock.mock.callCount(), 0)
  assert.deepEqual(await load(), image)
  assert.deepEqual(await load("/assets/avatars/projects/test_1.webp"), image)
  assert.deepEqual(
    await load("https://cdn.example.test/bucket" + path, "https://chat.example.test"),
    image,
  )
  type = "image/png"
  await assert.rejects(load())
  type = "image/webp"
  data = Buffer.from("<svg/>")
  await assert.rejects(load())
  data = Buffer.alloc(1024 * 1024 + 1)
  await assert.rejects(load())
  controller.abort()
  await assert.rejects(load())
  assert.equal(mock.mock.callCount(), 6)
})
