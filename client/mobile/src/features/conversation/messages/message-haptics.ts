import * as Haptics from "expo-haptics"
import { Platform } from "react-native"

export async function triggerMessageActionHaptic() {
  try {
    if (Platform.OS === "android") {
      await Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press)
      return
    }
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
  } catch {
    // Haptics must not prevent the message action sheet from opening.
  }
}
