import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, writeFile, readdir, rm, rename, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import ts from "typescript"
import * as auth from "../src/shared/auth.ts"
import { createSelections } from "../src/main/sdk/media-selection.ts"
import * as identity from "../src/main/message-files/file-identity.ts"
import * as policy from "../src/main/message-files/selection-policy.ts"
import type { SelectedMessageFileStore } from "../src/main/message-files/selected-message-file-store.ts"

const target = { targetId: "A", viewId: "v", conversationId: "chat", requestId: "r" }
const req = createRequire(import.meta.url)
const source = readFileSync(
  new URL("../src/main/message-files/selected-message-file-store.ts", import.meta.url),
  "utf8",
)
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
async function fixture(t: TestContext, beforeAccept?: () => void) {
  const dir = await mkdtemp(join(tmpdir(), "sdk-selected-"))
  const path = join(dir, "文件.txt")
  const calls: Buffer[] = []
  const signal = new AbortController()
  const mock: { SelectedMessageFileStore?: typeof SelectedMessageFileStore } = {}
  new Function("exports", "require", code)(mock, (name: string) => {
    if (name === "electron")
      return { dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [path] }) } }
    if (name === "../../shared/auth") return auth
    if (name === "../local-file-response") return {}
    if (name === "./selection-policy") return policy
    if (name === "./file-identity") return identity
    return req(name)
  })
  const files = new mock.SelectedMessageFileStore!(dir)
  const selections = createSelections(files, () => ({
    selection: () => signal.signal,
    async sendMedia(_snapshot, input, check) {
      await check()
      beforeAccept?.()
      calls.push(await readFile(input.source))
      return null
    },
  }))
  t.after(async () => {
    await selections.close()
    await rm(dir, { recursive: true, force: true })
  })
  const send = (token: string) => selections.send({ ...target, token, snapshotId: "s" })
  return { calls, path, files, dir, selections, send, signal }
}

test("已授权图片超过尺寸或大小限制必须转换，原令牌不能直接提交；合规 PNG 不改写", async (t) => {
  const { selections, send, calls } = await fixture(t)
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  )
  async function pick(bytes: Buffer) {
    return selections.importBytes({
      ...target,
      name: "图.png",
      bytes: Uint8Array.from(bytes).buffer,
    })
  }
  const wide = Buffer.from(png)
  wide.writeUInt32BE(1921, 16)
  for (const sample of [wide, Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)])]) {
    const source = await pick(sample)
    assert.ok(source.imageSource)
    await assert.rejects(send(source.token), { code: "media_not_accepted" })
    await selections.discard({ ...target, token: source.token })
  }
  const selected = await pick(png)
  const submit = (caption: string) =>
    selections.send({ ...target, token: selected.token, snapshotId: "s", caption })
  await assert.rejects(submit("字".repeat(5001)), /5000/)
  await submit("🙂".repeat(5000))
  assert.deepEqual(calls, [png])
})

test("选择时绑定文件身份，替换同大小原件或传入绝对路径均不能入队", async (t) => {
  const { calls, selections, path, send } = await fixture(t)
  await writeFile(path, "ab")
  const picked = await selections.choose({ ...target, kind: "file" }, {} as never)
  assert.ok(picked)
  assert.ok(!JSON.stringify(picked).includes(path))
  await rename(path, path + ".old")
  await writeFile(path, "cd")
  await assert.rejects(send(picked.token))
  assert.equal(calls.length, 0)
  await assert.rejects(
    selections.importBytes({ ...target, name: path, bytes: new ArrayBuffer(10) }),
  )
  assert.equal(await readFile(path, "utf8"), "cd")
})
test("待发送选择绑定原会话、换页即清理，过期后不允许提交", async (t) => {
  const { selections, files, send, signal, dir, calls } = await fixture(t)
  const picked = await selections.importBytes({
    ...target,
    name: "sample.txt",
    bytes: new ArrayBuffer(8),
  })
  await assert.rejects(
    selections.send({ ...target, conversationId: "other", token: picked.token, snapshotId: "s" }),
  )
  files.getFile(picked.token, target.targetId).selectedAt -= policy.selectionLifetimeMs + 1
  await assert.rejects(send(picked.token))
  signal.abort()
  await selections.close()
  assert.deepEqual(await readdir(join(dir, "pending-uploads")), [])
  assert.equal(calls.length, 0)
})
test("原生录屏去发送仅返回选择令牌，二次确认才提交，成功后清除原片且不能重复发送", async (t) => {
  const { selections, files, send, signal, dir, calls } = await fixture(t)
  const clip = Buffer.alloc(24)
  clip.write("ftyp", 4)
  const picked = await files.recordVideo(
    target.targetId,
    target.conversationId,
    signal.signal,
    async (path) => {
      await writeFile(path, clip)
      return { path, sizeBytes: clip.length }
    },
    async (_clip, canSend) => canSend,
  )
  assert.ok(picked)
  const selected = await selections.accept(target, signal.signal, picked, "video")
  assert.equal(calls.length, 0)
  const preview = await selections.preview(
    selected.token,
    new Request(selected.preview!, { headers: { range: "bytes=4-7" } }),
  )
  assert.equal(await preview.text(), "ftyp")
  await send(selected.token)
  await assert.rejects(send(selected.token))
  assert.deepEqual(calls, [clip])
  assert.deepEqual(await readdir(join(dir, "pending-uploads")), [])
})

test("录屏明确未受理时保留原件，可另存但不覆盖目标，再次手动确认后才回收", async (t) => {
  let attempts = 0
  const { files, selections, dir, signal, send, calls } = await fixture(t, () => {
    if (++attempts === 1) throw { outcome: "not_started" }
  })
  const clip = Buffer.alloc(24)
  clip.write("ftyp", 4)
  const picked = await files.recordVideo(
    target.targetId,
    target.conversationId,
    signal.signal,
    async (path) => {
      await writeFile(path, clip)
      return { path, sizeBytes: clip.length }
    },
    async () => true,
  )
  assert.ok(picked)
  const { token } = await selections.accept(target, signal.signal, picked, "video")
  await assert.rejects(send(token), { code: "media_not_accepted" })
  const output = join(dir, "原件.mp4")
  assert.ok(await selections.saveOriginal({ ...target, token }, async () => output))
  await assert.rejects(
    selections.saveOriginal({ ...target, token }, async () => output),
    { code: "export_failed" },
  )
  assert.deepEqual(await readFile(output), clip)
  assert.equal(attempts, 1)
  await send(token)
  assert.deepEqual(calls, [clip])
  assert.equal(attempts, 2)
  assert.deepEqual(await readdir(join(dir, "pending-uploads")), [])
})
test("SDK 明确拒绝时媒体保留人工重新确认机会，不按旧 outcome 锁死", async (t) => {
  let attempts = 0
  const { selections, send } = await fixture(t, () => {
    if (++attempts === 1) throw { outcome: "unknown", execution: "rejected", recovery: "none" }
  })
  const { token } = await selections.importBytes({
    ...target,
    bytes: Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3).buffer,
    durationMs: 1000,
    name: "语音.webm",
  })
  await assert.rejects(send(token), { code: "media_not_accepted" })
  assert.equal(attempts, 1)
  await send(token)
  assert.equal(attempts, 2)
})
test("试听只读取本次语音的字节，不发送；取消时令牌和暂存文件一并失效", async (t) => {
  const { selections, calls, dir, send } = await fixture(t)
  const bytes = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 5, 6).buffer
  const { token, preview } = await selections.importBytes({
    ...target,
    bytes,
    durationMs: 200,
    name: "语音.webm",
  })
  assert.ok(preview)
  const request = new Request(preview, { headers: { range: "bytes=4-5" } })
  const clip = await selections.preview(token, request)
  assert.equal(clip.status, 206)
  assert.equal(clip.headers.get("content-type"), "audio/webm")
  assert.deepEqual(new Uint8Array(await clip.arrayBuffer()), Uint8Array.of(5, 6))
  await selections.discard({ ...target, token })
  await assert.rejects(selections.preview(token, request))
  await assert.rejects(send(token))
  assert.deepEqual(calls, [])
  assert.deepEqual(await readdir(join(dir, "pending-uploads")), [])
})
test("结果未知的语音只允许另存或放弃，不能用原令牌再提交", async (t) => {
  let attempts = 0
  const { selections, dir, send } = await fixture(t, () => {
    attempts++
    throw { outcome: "unknown" }
  })
  const bytes = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3).buffer
  const { token } = await selections.importBytes({
    ...target,
    bytes,
    durationMs: 1000,
    name: "语音.webm",
  })
  await assert.rejects(send(token), { code: "unconfirmed" })
  await assert.rejects(send(token), { code: "unconfirmed" })
  assert.equal(attempts, 1)
  await selections.saveOriginal({ ...target, token }, async () => join(dir, "语音.webm"))
  assert.deepEqual(await readFile(join(dir, "语音.webm")), Buffer.from(bytes))
  await selections.discard({ ...target, token })
  assert.deepEqual(await readdir(join(dir, "pending-uploads")), [])
})
