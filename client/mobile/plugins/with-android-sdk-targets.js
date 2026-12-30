const { withGradleProperties } = require("expo/config-plugins")

module.exports = function withAndroidSdkTargets(config) {
  return withGradleProperties(config, (gradle) => {
    const targets = {
      "android.minSdkVersion": "26",
      reactNativeArchitectures: "arm64-v8a,x86_64",
    }
    gradle.modResults = gradle.modResults.filter(
      (item) => item.type !== "property" || !Object.hasOwn(targets, item.key)
    )
    for (const [key, value] of Object.entries(targets)) {
      gradle.modResults.push({ type: "property", key, value })
    }
    return gradle
  })
}
