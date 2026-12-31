import AsyncStorage from "@react-native-async-storage/async-storage"
import * as Crypto from "expo-crypto"
import { Platform } from "react-native"
import { rtcDeviceID } from "@/domain/rtc/rtc-device-id"

let pending: Promise<string> | undefined
const key = "magicchat.rtc.ring-device.v1"
const valid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

export function createRTCDeviceID(): string {
  return Platform.OS === "web" ? rtcDeviceID() : Crypto.randomUUID()
}

/** Shared by the call controller and push-grant registration, including retries. */
export function getRTCRingDeviceID(): Promise<string> {
  return (pending ??= (async () => {
    try {
      const existing = await AsyncStorage.getItem(key)
      if (existing && valid.test(existing)) return existing.toLowerCase()
    } catch {
      /* Keep one process ID when persistence is unavailable. */
    }
    const id = createRTCDeviceID()
    try {
      await AsyncStorage.setItem(key, id)
    } catch {
      /* Use the process ID. */
    }
    return id
  })())
}
