import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const delegate = path.join(root, "ios/app/AppDelegate.swift")
const original = await readFile(delegate, "utf8")
const expected = 'jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")'
assert.ok(original.includes(expected), "generate a clean iOS app with expo prebuild first")
const directory = process.env.RTC_IOS_BUILD_DIR
  ? path.resolve(process.env.RTC_IOS_BUILD_DIR)
  : await mkdtemp(path.join(tmpdir(), "magicchat-rtc-ios-app-"))
await mkdir(directory, { recursive: true })
const entitlements = path.join(directory, "entitlements.plist")
await writeFile(entitlements, `<?xml version="1.0"?><plist version="1.0"><dict>
<key>application-identifier</key><string>TESTMEET01.cloud.baizhi.chat</string>
<key>com.apple.developer.team-identifier</key><string>TESTMEET01</string>
<key>keychain-access-groups</key><array><string>TESTMEET01.cloud.baizhi.chat</string></array>
<key>get-task-allow</key><true/></dict></plist>`)
try {
  await writeFile(delegate, original.replace(expected, 'jsBundleURL(forBundleRoot: "tests/ios/app-entry")'))
  execFileSync("xcodebuild", ["-workspace", "app.xcworkspace", "-scheme", "app", "-configuration", "Debug",
    "-sdk", "iphonesimulator", "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", directory,
    `ARCHS=${process.arch === "arm64" ? "arm64" : "x86_64"}`, "ONLY_ACTIVE_ARCH=YES", "CODE_SIGNING_ALLOWED=YES",
    "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=TESTMEET01", `CODE_SIGN_ENTITLEMENTS=${entitlements}`, "build"],
  { cwd: path.join(root, "ios"), stdio: "inherit", timeout: 1800000 })
  console.log("RTC_IOS_TEST_APP=" + path.join(directory, "Build/Products/Debug-iphonesimulator/app.app"))
} finally {
  await writeFile(delegate, original)
}
