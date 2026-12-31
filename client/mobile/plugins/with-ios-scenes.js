const { withAppDelegate, withInfoPlist } = require("expo/config-plugins")
const { readFileSync } = require("node:fs")
const path = require("node:path")

function addSceneLifecycle(contents) {
  if (contents.includes("class MagicChatSceneDelegate:")) return contents
  const windowStartup = /#if os\(iOS\) \|\| os\(tvOS\)[\s\S]*?window = UIWindow\(frame: UIScreen.main.bounds\)[\s\S]*?#endif/
  if (!windowStartup.test(contents)) throw new Error("Cannot locate Expo window startup for Scene migration")
  return contents
    .replace("var window: UIWindow?", "var window: UIWindow?\n  var sceneLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?")
    .replace(windowStartup, "sceneLaunchOptions = launchOptions")
    + "\n" + readFileSync(path.join(__dirname, "ios-scene-delegate.swift"), "utf8")
}

module.exports = function withIosScenes(config) {
  config = withInfoPlist(config, config => {
    config.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [{
          UISceneConfigurationName: "Default Configuration",
          UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).MagicChatSceneDelegate",
        }],
      },
    }
    return config
  })
  return withAppDelegate(config, config => {
    if (config.modResults.language !== "swift") throw new Error("Scene lifecycle requires Swift AppDelegate")
    config.modResults.contents = addSceneLifecycle(config.modResults.contents)
    return config
  })
}
module.exports.addSceneLifecycle = addSceneLifecycle
