package cloud.baizhi.digitinput

import android.os.Handler
import android.os.Looper
import android.text.InputFilter
import android.text.InputType
import android.text.Spanned
import android.text.method.PasswordTransformationMethod
import android.text.method.SingleLineTransformationMethod
import android.view.View
import android.widget.EditText
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

class DigitInputModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("MagicChatDigitInput")

    Function("attach") { tag: Int ->
      main.post {
        val input = runCatching { appContext.findView<View>(tag) }.getOrNull() as? EditText ?: return@post
        // 先筛选数字，再让原生 maxLength 根据剩余空间和选区截断，粘贴时分隔符不占位。
        val filters = input.filters.filterNot { it is DigitFilter }
        input.filters = arrayOf(DigitFilter(input, tag), *filters.toTypedArray())
      }
      Unit
    }

    Function("syncPasswordMask") { tag: Int ->
      main.post {
        val input = runCatching { appContext.findView<View>(tag) }.getOrNull() as? EditText ?: return@post
        syncPasswordMask(input)
      }
      Unit
    }
  }
}

// 系统默认在 onTextChanged 中给最后一个字符添加临时可见标记。保留原生密码遮罩，跳过此步骤。
private object ImmediatePasswordMask : PasswordTransformationMethod() {
  override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) = Unit
}

private fun syncPasswordMask(input: EditText) {
  val type = input.inputType and (InputType.TYPE_MASK_CLASS or InputType.TYPE_MASK_VARIATION)
  val current = input.transformationMethod
  val next = when {
    type == (InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD) -> ImmediatePasswordMask
    type == InputType.TYPE_CLASS_TEXT && current === ImmediatePasswordMask -> SingleLineTransformationMethod.getInstance()
    else -> return
  }
  if (current === next) return
  val start = input.selectionStart
  val end = input.selectionEnd
  input.transformationMethod = next
  if (start in 0..input.length() && end in 0..input.length()) input.setSelection(start, end)
}

private class DigitFilter(input: EditText, private val tag: Int) : InputFilter {
  private val owner = WeakReference(input)

  override fun filter(source: CharSequence, start: Int, end: Int, dest: Spanned, dstart: Int, dend: Int): CharSequence? {
    if (start == end || owner.get()?.id != tag) return null
    val digits = source.subSequence(start, end).filter { it in '0'..'9' }
    if (digits.length == end - start) return null
    // 无效输入不能把原先选中的数字删除。
    return if (digits.isEmpty()) dest.subSequence(dstart, dend) else digits
  }
}
