import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readUIMessage, uiLinkTarget } from '../dist/typescript/index.js'

const cases = JSON.parse(
  readFileSync(new URL('../../shared/fixtures/ui-url-escapes.json', import.meta.url), 'utf8'),
)
test('built SDK preserves server-valid URL byte escapes and rejects escaped controls', () => {
  for (const { url, valid } of cases) {
    assert.equal(uiLinkTarget(url) !== null, valid, url)
    if (valid) assert.equal(uiLinkTarget(url).url, url, 'byte escapes must remain unchanged')
    for (const type of ['link', 'button', 'markdown']) {
      const block =
        type === 'markdown' ? { type, text: `[入口](${url})` } : { type, title: '入口', url }
      const body = {
        type: 'ui',
        version: 1,
        blocks: [
          { type: 'text', text: '保留正文' },
          block,
          {
            type: 'choice',
            title: '选择',
            selection: 'single',
            options: [
              { id: 'a', label: '甲' },
              { id: 'b', label: '乙' },
            ],
          },
        ],
      }
      assert.equal(readUIMessage(body) !== null, valid, `${type}: ${url}`)
    }
  }
})
