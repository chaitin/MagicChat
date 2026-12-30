import assert from "node:assert/strict"
import { createRequire } from "node:module"
import test from "node:test"

const require = createRequire(import.meta.url)
const selectionPlugin = require("../plugins/with-message-selection-menu.js")

const mainActivity = `package cloud.baizhi.chat

import android.os.Bundle
import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
}
`

test("点击消息文字区域外会关闭原生菜单并清除选区", () => {
  const generated = selectionPlugin.addMessageSelectionActivityCode(mainActivity)

  assert.match(generated, /private var activeMessageSelectionActionMode: ActionMode\? = null/)
  assert.match(generated, /dismissMessageTextSelectionOutside\(event\)/)
  assert.match(
    generated,
    /getGlobalVisibleRect\(bounds\)[\s\S]*?bounds\.contains\(event\.rawX\.toInt\(\), event\.rawY\.toInt\(\)\)/
  )
  assert.match(
    generated,
    /if \(!touchedSelection\) \{\s*activeMessageSelectionActionMode\?\.finish\(\)/
  )
  assert.match(
    generated,
    /\(textView\.text as\? Spannable\)\?\.let \{ Selection\.removeSelection\(it\) \}/
  )
  assert.match(generated, /override fun onDestroyActionMode[\s\S]*?clearMessageTextSelection\(textView\)/)
})

test("系统选词菜单保留平台动作，只增加消息操作，旧预构建升级后不重复生成", () => {
  for (const suffix of ["", ".sdkcandidate", ".sdkdebug"]) {
    const source = mainActivity.replace("package cloud.baizhi.chat", "package cloud.baizhi.chat" + suffix)
    const generated = selectionPlugin.addMessageSelectionActivityCode(source)
    assert.doesNotMatch(generated, /menu\.clear\(|MESSAGE_ACTION_(REPLY|FORWARD|REVOKE|MULTI_SELECT|REACT|CREATE_TOPIC)/)
    assert.equal(generated.match(/menu\.add\(/g)?.length, 1)
    assert.match(generated, /menu\.findItem\(MESSAGE_ACTION_MORE\) != null/)
    assert.match(generated, /MessageSelectionEvents\.emit\("more", messageId\)/)
    assert.match(generated, /view !is EditText/)
    const legacy = generated.replace("return parts[2]", "// 旧菜单\n    return parts[2]")
    assert.equal(selectionPlugin.addMessageSelectionActivityCode(legacy), generated)
    assert.equal(selectionPlugin.addMessageSelectionActivityCode(generated), generated)
  }
  const resources = selectionPlugin.addMessageSelectionStrings({})
  selectionPlugin.addMessageSelectionStrings(resources)
  assert.deepEqual(resources.string, [{ $: { name: "message_action_more" }, _: "消息操作" }])
})

test("iOS 在系统推荐操作后追加唯一的消息操作", () => {
  const source = selectionPlugin.iosSource
  assert.match(source, /\[suggestedActions mutableCopy\]/)
  assert.equal(source.match(/MagicChatCreateMessageAction\(@/g)?.length, 1)
  assert.match(source, /MagicChatCreateMessageAction\(@"消息操作", @"more", messageId\)/)
})

test("执行复制后也会结束文字选择模式", () => {
  const generated = selectionPlugin.addMessageSelectionActivityCode(mainActivity)

  assert.match(
    generated,
    /val handled = textView\.onTextContextMenuItem\(item\.itemId\)\s*mode\.finish\(\)\s*return handled/
  )
})
