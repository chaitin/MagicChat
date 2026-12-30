import { preferences } from "@/sdk/preferences"
const browserMessageNotificationStorageKey =
  "client-web:browser-message-notification-enabled"
const messageNotificationSoundStorageKey =
  "client-web:message-notification-sound-enabled"
let fallbackBrowserMessageNotificationEnabled = true
let fallbackMessageNotificationSoundEnabled = true

export function isBrowserMessageNotificationEnabled() {
  if (typeof window === "undefined") {
    return fallbackBrowserMessageNotificationEnabled
  }

  try {
    return (
      preferences.sync.getItem(browserMessageNotificationStorageKey) !==
      "false"
    )
  } catch {
    return fallbackBrowserMessageNotificationEnabled
  }
}

export function setBrowserMessageNotificationEnabled(enabled: boolean) {
  fallbackBrowserMessageNotificationEnabled = enabled
  if (typeof window === "undefined") {
    return
  }

  try {
    preferences.sync.setItem(
      browserMessageNotificationStorageKey,
      String(enabled)
    )
  } catch {
    // Keep the in-memory setting usable when browser storage is unavailable.
  }
}

export function isMessageNotificationSoundEnabled() {
  if (typeof window === "undefined") {
    return fallbackMessageNotificationSoundEnabled
  }

  try {
    const stored = preferences.sync.getItem(
      messageNotificationSoundStorageKey
    )
    return stored !== "false"
  } catch {
    return fallbackMessageNotificationSoundEnabled
  }
}

export function setMessageNotificationSoundEnabled(enabled: boolean) {
  fallbackMessageNotificationSoundEnabled = enabled
  if (typeof window === "undefined") {
    return
  }

  try {
    preferences.sync.setItem(
      messageNotificationSoundStorageKey,
      String(enabled)
    )
  } catch {
    // Keep the in-memory setting usable when browser storage is unavailable.
  }
}
