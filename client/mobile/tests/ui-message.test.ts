import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { normalizeClientMessage } from "../src/data/messages/message-normalizer.ts"
import { collectMessageResources } from "../src/domain/messages/message-presenter.ts"
import { createChatRecordStore, presentChatRecordMessages } from "../src/features/chat-records/chat-record-model.ts"
const fixtures = JSON.parse(readFileSync(new URL("../../shared/fixtures/ui-messages.json", import.meta.url), "utf8"))
function message(body: unknown) { return { id: "message", conversation_id: "conversation", seq: 1, created_at: "2026-01-01T00:00:00Z", sender: { type: "app", id: "app" }, body, summary: "服务端摘要" } }
test("Android and iOS share UI normalization and nested authenticated resource collection", () => {
  for (const body of fixtures.stored) {
    const value = normalizeClientMessage(message(body))
    assert.equal(value.body.type, "ui")

  }
  assert.equal(collectMessageResources([normalizeClientMessage(message(fixtures.stored[0]))]).length, 2)
})
test("mobile unknown UI versions retain raw content and render summary without controls", () => {
  const body = { ...fixtures.stored[0], version: 2 }
  const value = normalizeClientMessage(message(body))
  assert.deepEqual(value.body, { type: "unsupported", summary: "服务端摘要" })
})

for (const platform of ["Android", "iOS"]) {
  test(`${platform} accepts server-valid Markdown complexity and full-budget static choice copies`, () => {
    const cases=JSON.parse(readFileSync(new URL("../../shared/fixtures/ui-markdown-complexity.json",import.meta.url),"utf8")) as {source:string;valid:boolean}[]
    for (const value of cases) {
      const body={type:"ui",version:1,blocks:[{type:"markdown",text:value.source}]}
      assert.equal(normalizeClientMessage(message(body)).body.type,value.valid?"ui":"unsupported")
    }
    const fixture=JSON.parse(readFileSync(new URL("../../shared/fixtures/ui-static-choice-boundary.json",import.meta.url),"utf8"))
    const copy=normalizeClientMessage(message(fixture.stored))
    assert.equal(copy.body.type,"ui")
    assert.equal(fixture.stored.blocks[1].text.split("• ").length,21)
  })
}

test("Android and iOS retain a single-item UI forward envelope and nested attachments", () => {
  const ui = {
    type: "ui", version: 1,
    blocks: [{ type: "text", text: "静态副本" }, { type: "image", file_id: "11111111-1111-4111-8111-111111111111", width: 320, height: 160, alt: "图片" }],
  }
  const value = normalizeClientMessage(message({
    type: "forward_bundle", item_count: 1,
    items: [{ body: ui, sender_name: "原应用", sender_type: "app", sent_at: "2026-01-01T00:00:00Z", summary: "静态副本" }],
  }))
  assert.equal(value.body.type, "forward_bundle")
  if (value.body.type !== "forward_bundle") throw new Error("forward envelope lost")
  assert.equal(value.body.items[0].senderName, "原应用")
  assert.equal(value.body.items[0].body.type, "ui")
  // Chat-record screens load resources from the opened envelope items.
  assert.equal(collectMessageResources(value.body.items).length, 1)
})

for (const platform of ["Android", "iOS"]) {
  test(`${platform} keeps unknown and invalid UI items as inert summaries inside usable chat records`, () => {
    const cases=JSON.parse(readFileSync(new URL("../../shared/fixtures/ui-forward-fallbacks.json",import.meta.url),"utf8")) as {name:string;body:unknown;summary:string}[]
    const item=(body:unknown,summary:string)=>({body,summary,sender_name:"原应用",sender_type:"app",sent_at:"2026-01-01T00:00:00Z"})
    for (const fixture of cases) {
      const raw={type:"forward_bundle",item_count:3,items:[
        item({type:"text",content:"有效邻居"},"邻居摘要"),
        item(fixture.body,fixture.summary),
        item({type:"image",file_id:"valid-image"},"图片摘要"),
      ]}
      const value=normalizeClientMessage(message(raw))
      assert.equal(value.body.type,"forward_bundle",fixture.name)
      if(value.body.type!=="forward_bundle") throw new Error("bundle lost")
      assert.deepEqual(value.body.items[1].body,{type:"unsupported",summary:fixture.summary})
      assert.deepEqual(value.body.items[0].body,{type:"text",content:"有效邻居"})
      assert.deepEqual(value.body.items[2].body,{type:"image",fileId:"valid-image"})
      const store=createChatRecordStore(`account/${platform}`)
      const id=store.add(value.body)
      const record=store.get(id)!
      const presented=presentChatRecordMessages(record,id)
      assert.equal(presented.length,3)
      assert.deepEqual(presented[1].message.body,{type:"unsupported",summary:fixture.summary})
      assert.deepEqual(collectMessageResources(presented.map(row=>row.message)).map(resource=>resource.fileId),["valid-image"])

      const parent=normalizeClientMessage(message({type:"forward_bundle",item_count:2,items:[item(raw,"子记录"),item({type:"text",content:"父正文"},"父摘要")]}))
      assert.equal(parent.body.type,"forward_bundle")
      if(parent.body.type!=="forward_bundle") throw new Error("parent lost")
      const child=parent.body.items[0].body
      assert.equal(child.type,"forward_bundle")
      if(child.type!=="forward_bundle") throw new Error("nested record lost")
      assert.deepEqual(child.items[1].body,{type:"unsupported",summary:fixture.summary})
      const childId=store.add(child)
      assert.equal(presentChatRecordMessages(store.get(childId)!,childId).length,3)
    }
  })
}

test("Android and iOS normalization preserve cards with server-valid URL byte escapes", () => {
  const cases = JSON.parse(readFileSync(new URL("../../shared/fixtures/ui-url-escapes.json", import.meta.url), "utf8")) as { url: string; valid: boolean }[]
  for (const { url, valid } of cases) {
    for (const type of ["link", "button", "markdown"]) {
      const block = type === "markdown" ? { type, text: `[入口](${url})` } : { type, title: "入口", url }
      const body = { type: "ui", version: 1, blocks: [block, { type: "text", text: "保留其他内容" }] }
      const value = normalizeClientMessage(message(body))
      assert.equal(value.body.type, valid ? "ui" : "unsupported", `${type}: ${url}`)
    }
  }
})
