import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { readConfirmedBody } from "../../sdk/typescript/portable/message-body.ts"
import {
  readUIMessage,
  uiChoice,
  uiAttachmentIds,
  uiPublicText,
  uiLinkTarget,
  validateUIMarkdown,
} from "../../sdk/typescript/ui-message.ts"
const fixtures = JSON.parse(
  readFileSync(new URL("../../shared/fixtures/ui-messages.json", import.meta.url), "utf8"),
) as { stored: unknown[] }
test("shared Markdown budgets count semantic elements equally on server and clients", () => {
  const cases = JSON.parse(
    readFileSync(
      new URL("../../shared/fixtures/ui-markdown-complexity.json", import.meta.url),
      "utf8",
    ),
  ) as { name: string; source: string; nodes?: number; valid: boolean }[]
  for (const value of cases) {
    const budget = { nodes: 0 }
    assert.equal(validateUIMarkdown(value.source, budget), value.valid, value.name)
    if (value.valid) assert.equal(budget.nodes, value.nodes, value.name)
    const body = { type: "ui", version: 1, blocks: [{ type: "markdown", text: value.source }] }
    assert.equal(readUIMessage(body) !== null, value.valid, value.name)
  }
  const budget = { nodes: 0 }
  assert.equal(validateUIMarkdown(cases[0].source, budget), true)
  assert.equal(validateUIMarkdown(cases[0].source, budget), true)
  assert.equal(validateUIMarkdown(cases[0].source, budget), false)
})

test("full-budget static choice copies render without truncation or interaction", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("../../shared/fixtures/ui-static-choice-boundary.json", import.meta.url),
      "utf8",
    ),
  )
  for (const raw of [fixture.source, fixture.stored]) {
    const value = { body: readConfirmedBody(raw) }
    assert.equal(value.body!.type, "ui")
  }
  assert.equal(uiChoice(fixture.stored), undefined)
  const overflow = structuredClone(fixture.stored)
  overflow.blocks[0].text += "x"
  assert.equal(readUIMessage(overflow), null)
})

test("forwarded unknown UI bodies retain an item summary and valid neighboring content", () => {
  const cases = JSON.parse(
    readFileSync(
      new URL("../../shared/fixtures/ui-forward-fallbacks.json", import.meta.url),
      "utf8",
    ),
  ) as { body: unknown; summary: string }[]
  for (const fixture of cases) {
    const item = (body: unknown, summary: string) => ({
      body,
      summary,
      sender_name: "原应用",
      sender_type: "app",
      sent_at: "2026-01-01T00:00:00Z",
    })
    const raw = {
      type: "forward_bundle",
      item_count: 2,
      items: [
        item(fixture.body, fixture.summary),
        item({ type: "text", content: "有效邻居" }, "邻居"),
      ],
    }
    const value = { body: readConfirmedBody(raw) }
    assert.equal(value.body!.type, "forward_bundle")
    if (value.body!.type !== "forward_bundle") throw new Error("bundle lost")
    assert.deepEqual(
      (
        value.body as Extract<
          NonNullable<ReturnType<typeof readConfirmedBody>>,
          { type: "forward_bundle" }
        >
      ).items[0].body,
      { type: "unsupported", summary: fixture.summary },
    )
    assert.deepEqual(
      (
        value.body as Extract<
          NonNullable<ReturnType<typeof readConfirmedBody>>,
          { type: "forward_bundle" }
        >
      ).items[1].body,
      { type: "text", content: "有效邻居" },
    )
  }
})

test("shared UI fixtures survive desktop normalization with raw body and summary", () => {
  for (const raw of fixtures.stored) {
    const body = readUIMessage(raw)
    assert.ok(body)
    const value = { body: readConfirmedBody(raw) }
    assert.equal(value.body!.type, "ui")
  }
  const body = readUIMessage(fixtures.stored[0])!
  assert.equal(uiChoice(body)?.selection, "multiple")
  assert.equal(uiAttachmentIds(body).length, 2)
  assert.match(uiPublicText(body), /https:\/\/example.com\/docs/)
  assert.doesNotMatch(uiPublicText(body), /11111111|22222222|option_ids/)
})
test("unknown version or any invalid component produces one inactive fallback", () => {
  for (const raw of [
    {
      type: "ui",
      version: 2,
      blocks: [{ type: "button", title: "查看", url: "https://example.com" }],
    },
    {
      type: "ui",
      version: 1,
      blocks: [
        { type: "text", text: "正文" },
        { type: "button", title: "查看", url: "javascript:alert(1)" },
      ],
    },
    { type: "ui", version: 1, blocks: [{ type: "markdown", text: "<script>alert(1)</script>" }] },
  ]) {
    assert.equal(readUIMessage(raw), null)
    assert.equal(readConfirmedBody(raw), undefined)
  }
  assert.equal(uiLinkTarget("https://user:pass@example.com"), null)
  assert.equal(uiLinkTarget("https://example.com/%0a"), null)
  assert.ok(uiLinkTarget("https://例子.测试/path")?.hostname.startsWith("xn--"))
})

test("choice layout and submission are optional, strictly validated and preserved", () => {
  for (const selection of ["single", "multiple"]) {
    for (const layout of [undefined, "row", "column"]) {
      for (const mode of [undefined, "confirm", "immediate"]) {
        const choice = { type: "choice", title: "安排", selection, ...(layout ? { layout } : {}), ...(mode ? { submit_mode: mode } : {}), options: [{ id: "a", label: "今天" }, { id: "b", label: "明天" }] }
        const raw = { type: "ui", version: 1, blocks: [{ type: "row", items: [{ type: "text", text: "正文" }, choice] }] }
        if (selection === "multiple" && mode === "immediate") assert.equal(readUIMessage(raw), null)
        else assert.deepEqual(uiChoice(readUIMessage(raw)!), choice)
      }
    }
  }
  for (const field of ["layout", "submit_mode"]) {
    for (const value of [null, "", "invalid", 1, false]) {
      assert.equal(readUIMessage({ type: "ui", version: 1, blocks: [{ type: "choice", title: "安排", selection: "single", [field]: value, options: [{ id: "a", label: "今天" }, { id: "b", label: "明天" }] }] }), null)
    }
  }
})

test("option colors survive parsing and normalization without changing public text", () => {
  for (const selection of ["single", "multiple"]) {
    for (const color of [undefined, "green", "blue", "purple", "amber", "red", "neutral"]) {
      const option = { id: "a", label: "推荐", ...(color ? { color } : {}) }
      const raw = { type: "ui", version: 1, blocks: [{ type: "choice", title: "安排", selection, options: [option, { id: "b", label: "其他" }] }] }
      const body = readUIMessage(raw)!
      assert.ok(body)
      assert.deepEqual(uiChoice(body)!.options[0], option)
      assert.equal(readConfirmedBody(raw)!.type, "ui")
      assert.doesNotMatch(uiPublicText(body), /green|blue|purple|amber|red|neutral/)
    }
  }
  for (const color of [null, "", "pink", "#07c160", true, 1, ["green"], { value: "green" }]) {
    assert.equal(readUIMessage({ type: "ui", version: 1, blocks: [{ type: "choice", title: "安排", selection: "single", options: [{ id: "a", label: "推荐", color }, { id: "b", label: "其他" }] }] }), null)
  }
})
