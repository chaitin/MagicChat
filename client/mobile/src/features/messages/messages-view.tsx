import type { ComponentProps } from "react"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { useXGUITheme } from "@/xgui"
import { ConversationList } from "./conversation-list"

export function MessagesView(props: ComponentProps<typeof ConversationList>) {
  const { colors } = useXGUITheme()
  return (
    <KeyboardAwareScreen contentBackground={colors.background0} edges={[]} scrollable={false}>
      <ConversationList {...props} />
    </KeyboardAwareScreen>
  )
}
