// Expo replaces these literals while bundling the isolated native test entry.
declare const process: {
  env: {
    EXPO_PUBLIC_RTC_E2E_URL?: string
    EXPO_PUBLIC_RTC_E2E_NONCE?: string
  }
}
