import { requireOptionalNativeModule } from "expo-modules-core"
import { findNodeHandle, type TextInput } from "react-native"

const digitInput = requireOptionalNativeModule<{
  attach: (tag: number) => void
  syncPasswordMask?: (tag: number) => void
}>("MagicChatDigitInput")

export function attachDigitFilter(input: TextInput | null) {
  const tag = findNodeHandle(input)
  if (tag != null) digitInput?.attach(tag)
}

export function syncPasswordMask(input: TextInput | null) {
  if (!input || !digitInput?.syncPasswordMask) return
  const tag = findNodeHandle(input)
  if (tag != null) digitInput.syncPasswordMask(tag)
}
