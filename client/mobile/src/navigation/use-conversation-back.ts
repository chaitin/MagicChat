import { useEffect } from "react"
import { BackHandler } from "react-native"
import { useXGUIOverlayBackHandler } from "@/xgui/components/xgui-overlay-host"

// Refocusing the page can register after the overlay listener. Always give
// the current highest overlay the first opportunity to consume Android Back.
export function useConversationBack(focused: boolean, back: () => boolean) {
  const requestClose = useXGUIOverlayBackHandler(back)
  useEffect(() => {
    if (!focused) return
    const listener = BackHandler.addEventListener("hardwareBackPress", requestClose)
    return () => listener.remove()
  }, [focused, requestClose])
}
