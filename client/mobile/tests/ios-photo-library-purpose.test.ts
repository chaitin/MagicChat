import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { nativeProjectFixture } from "./native-project-fixture.ts"

const root = new URL("../", import.meta.url)
const photoLibraryUsage =
  "即应需要访问您选择的照片和视频，用于在聊天中发送图片或视频。"
const photoLibraryAddUsage =
  "即应需要将您主动保存的图片和视频写入相册，例如将聊天中的视频保存到系统“照片”。"

test("iOS 相册权限文案说明具体用途和使用示例", async () => {
  const nativeRoot = await nativeProjectFixture()
  const [appConfig, iosInfo] = await Promise.all([
    readFile(new URL("app.json", root), "utf8").then(JSON.parse),
    readFile(new URL("ios/app/Info.plist", nativeRoot), "utf8"),
  ])
  const plugins = new Map(
    appConfig.expo.plugins
      .filter((plugin: unknown) => Array.isArray(plugin))
      .map(([name, options]: [string, Record<string, unknown>]) => [
        name,
        options,
      ])
  )

  assert.equal(
    appConfig.expo.ios.infoPlist.NSPhotoLibraryUsageDescription,
    photoLibraryUsage
  )
  assert.equal(
    appConfig.expo.ios.infoPlist.NSPhotoLibraryAddUsageDescription,
    photoLibraryAddUsage
  )
  assert.equal(
    plugins.get("expo-media-library")?.photosPermission,
    photoLibraryUsage
  )
  assert.equal(
    plugins.get("expo-media-library")?.savePhotosPermission,
    photoLibraryAddUsage
  )
  assert.equal(
    plugins.get("expo-image-picker")?.photosPermission,
    photoLibraryUsage
  )
  assert.match(
    iosInfo,
    new RegExp(
      `<key>NSPhotoLibraryUsageDescription</key>\\s*<string>${photoLibraryUsage}</string>`
    )
  )
  assert.match(
    iosInfo,
    new RegExp(
      `<key>NSPhotoLibraryAddUsageDescription</key>\\s*<string>${photoLibraryAddUsage}</string>`
    )
  )
})
