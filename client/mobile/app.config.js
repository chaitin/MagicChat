// 两个隔离包既不覆盖正式版，也不互相覆盖。是否开放正常读写以最终包名为准。
module.exports = ({ config }) => {
  const mode = process.env.EXPO_PUBLIC_SDK_CANDIDATE
  const plugins = config.plugins.filter(plugin => plugin !== "./plugins/with-jpush-vendor-channels")
  if (mode !== "1" && mode !== "product") return { ...config, plugins }
  const product = mode === "product"
  const candidateBuild = 41
  const id = product ? "cloud.baizhi.chat.sdkcandidate" : "cloud.baizhi.chat.sdkdebug"
  return {
    ...config,
    plugins,
    name: product ? "即应候选版" : "MagicChat SDK",
    scheme: product ? "magicchat-sdkcandidate" : "magicchat-sdkdebug",
    android: { ...config.android, package: id, allowBackup:false,
      ...(product ? {
        versionCode: candidateBuild,
        blockedPermissions: ["android.permission.REQUEST_INSTALL_PACKAGES", "android.permission.SYSTEM_ALERT_WINDOW"],
      } : {}),
    },
    ios: { ...config.ios, bundleIdentifier: id, ...(product ? { buildNumber: String(candidateBuild) } : {}) },
  }
}
