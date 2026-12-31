import { useEffect } from "react"
import { BackHandler } from "react-native"
import { nativeModalPresentation } from "@/xgui/components/xgui-native-modal-state"

export function useSheetBackHandler({
  disabled = false,
  onDismiss,
  open,
}: {
  disabled?: boolean
  onDismiss: () => void
  open: boolean
}) {
  useEffect(() => {
    if (!open) return

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (nativeModalPresentation.getSnapshot()) return false
        if (!disabled) onDismiss()
        return true
      }
    )
    return () => subscription.remove()
  }, [disabled, onDismiss, open])
}
