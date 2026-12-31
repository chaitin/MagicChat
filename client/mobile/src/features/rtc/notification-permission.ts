import { AppState, PermissionsAndroid, Platform } from "react-native";

let requested = false;

export async function requestRTCNotifications() {
  if (
    Platform.OS !== "android" ||
    Number(Platform.Version) < 33 ||
    AppState.currentState !== "active" ||
    requested
  )
    return;
  requested = true;
  try {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (await PermissionsAndroid.check(permission)) return;
    if (AppState.currentState !== "active") {
      requested = false;
      return;
    }
    await PermissionsAndroid.request(permission);
  } catch {
    // A declined or unavailable notification permission must not block calls.
  }
}
