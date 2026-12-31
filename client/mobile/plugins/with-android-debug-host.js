const { withMainApplication } = require("expo/config-plugins")

function useApplicationDebugMode(contents) {
  if (contents.includes("useDevSupport = BuildConfig.DEBUG")) return contents
  const host = /ExpoReactHostFactory\.getDefaultReactHost\(\s*\n\s*context = applicationContext,/
  if (!host.test(contents)) throw new Error("Cannot locate Expo ReactHost debug configuration")
  return contents.replace(host, match => match + "\n      useDevSupport = BuildConfig.DEBUG,")
}

module.exports = function withAndroidDebugHost(config) {
  return withMainApplication(config, config => {
    if (config.modResults.language !== "kt") throw new Error("ReactHost debug mode requires Kotlin MainApplication")
    config.modResults.contents = useApplicationDebugMode(config.modResults.contents)
    return config
  })
}
module.exports.useApplicationDebugMode = useApplicationDebugMode
