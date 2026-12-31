import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export function buildScreenPicker() {
  if (process.platform !== "darwin") return
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
  const contents = path.join(root, "out/native/MagicChatScreenPicker.app/Contents")
  mkdirSync(path.join(contents, "MacOS"), { recursive: true })
  execFileSync(
    "xcrun",
    [
      "clang",
      "-fobjc-arc",
      "-framework",
      "Cocoa",
      "-framework",
      "ScreenCaptureKit",
      "-mmacosx-version-min=15.2",
      "-arch",
      "arm64",
      "-arch",
      "x86_64",
      path.join(root, "native/screen-picker.m"),
      "-o",
      path.join(contents, "MacOS/MagicChatScreenPicker"),
    ],
    { stdio: "inherit" },
  )
  writeFileSync(
    path.join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>MagicChatScreenPicker</string>
<key>CFBundleIdentifier</key><string>chat.jiying.desktop.next.screen-picker</string>
<key>CFBundleName</key><string>即应屏幕共享</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>15.2</string>
<key>LSUIElement</key><true/>
</dict></plist>`,
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildScreenPicker()
