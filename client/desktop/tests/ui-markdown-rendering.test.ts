import { uiLayout, uiChoiceWebColors } from "../../shared/ui-message.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"
import vm from "node:vm"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import ts from "typescript"
import * as messages from "../../sdk/typescript/ui-message.ts"

const require = createRequire(import.meta.url)
const source = readFileSync(
  new URL("../src/renderer/features/chat/ui-message.tsx", import.meta.url),
  "utf8",
)
const output = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
}).outputText
const overrides: Record<string, unknown> = {
  "../../../../../shared/ui-message": { uiLayout, uiChoiceWebColors },
  "react-markdown": { __esModule: true, default: ReactMarkdown },
  "remark-gfm": { __esModule: true, default: remarkGfm },
  "../../../../../sdk/typescript/ui-message.ts": messages,
  "../../../../../shared/ui-choice-session": {},
  "@/components/ui/dialog": { Dialog: () => null },
  "./sdk-attachment": {},
}
const module = { exports: {} as { UIMessageCard: React.ElementType } }
new vm.Script(`(function(require, exports, module) {${output}\n})`).runInThisContext()(
  (id: string) => (id in overrides ? overrides[id] : require(id)),
  module.exports,
  module,
)

test("desktop Markdown task lists keep distinct, read-only checked states", () => {
  const body = {
    type: "ui",
    version: 1,
    blocks: [{ type: "markdown", text: "- [x] 已完成事项\n- [ ] 待办事项" }],
  }
  assert.ok(messages.readUIMessage(body))
  const markup = renderToStaticMarkup(React.createElement(module.exports.UIMessageCard, { body }))
  const inputs = markup.match(/<input\b[^>]*>/g) ?? []
  assert.equal(inputs.length, 2)
  for (const input of inputs) {
    assert.match(input, /type="checkbox"/)
    assert.match(input, /disabled=""/)
    assert.match(input, /readOnly=""/)
  }
  assert.match(inputs[0], /checked=""/)
  assert.doesNotMatch(inputs[1], /checked=/)
  assert.match(markup, /已完成事项/)
  assert.match(markup, /待办事项/)
})
