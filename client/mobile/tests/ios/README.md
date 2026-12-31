# iOS simulator application acceptance

Use a disposable, booted iPhone simulator whose name contains `Test`. Install
Xcode, CocoaPods and Maestro. All server fixture routes exist only in Go tests.

1. From this repository root, configure isolated `POSTGRES_TEST_DSN`, `LIVEKIT_TEST_URL`,
   `LIVEKIT_TEST_API_KEY`, `LIVEKIT_TEST_API_SECRET` and a UUID
   `RTC_MOBILE_TEST_NONCE`. Run `python3 scripts/test-meet-joint.py --meet-binary /path/to/meeting-service --meet-static-dir /path/to/meeting-web
   --mobile-ready /tmp/rtc-ios-ready.json`. Use the verified custom SFU and route
   its signed webhook to `MAGICMEET_TEST_WEBHOOK_LISTEN`.
2. From `client/mobile`, run `pnpm exec expo prebuild --platform ios` if the native
   workspace does not exist, then `pnpm test:rtc:ios:app:build`. The build prints
   `RTC_IOS_TEST_APP`; it restores the generated AppDelegate after selecting the
   test entry and adds simulator keychain entitlements only to the test build.
3. Start Metro on port 8081 with `EXPO_PUBLIC_RTC_E2E_URL` set to the fixture's
   `url` and `EXPO_PUBLIC_RTC_E2E_NONCE` equal to `RTC_MOBILE_TEST_NONCE`:
   `pnpm exec expo start --localhost --port 8081`.
4. Set `RTC_IOS_TEST_DEVICE`, `RTC_IOS_TEST_APP`, `LIVEKIT_MOBILE_FIXTURE_PATH` to
   `/tmp/rtc-ios-ready.json`, and optionally `MAESTRO_BIN`. Run
   `pnpm test:rtc:ios:app`. Keep the same nonce in this process.

The runner uses production routes, embedded meeting page, headless native runtime and CXProvider bridge.
It verifies persisted account restoration after process termination, incoming
answer, received audio RTP, no microphone publication before consent, microphone
RTP at the caller, hangup and business/SFU cleanup. Screenshots and UI execution
results are retained in the printed temporary artifact directory. Test credentials
remain in the isolated fixture. The runner stops the fixture and removes its apps.

The iOS 18 simulator runtime contains FaceTime resources without an executable.
Its callservicesd otherwise immediately ends incoming calls with “there wont be
a UI to host the call”. In that runtime, the runner installs `SimulatorCallUI`, a
test-only `facetime:` URL host, and returns to MagicChat to answer using its UI.
This simulates the system UI host; it does not replace the business service,
CXProvider bridge or media SDK. It does not validate Apple APNs/PushKit delivery
or the physical device's system incoming-call UI. Those production checks use
signed deployment and devices. Delete the disposable simulator after testing to
remove the fixture CA and keychain data.

Run `pnpm test:rtc:ios` separately for the production bridge's native lifecycle,
CallKit action ordering, cancellation and persistence regression cases. Run large
capacity tests separately from simulator builds and database migration tests to
keep their resource measurements interpretable.
