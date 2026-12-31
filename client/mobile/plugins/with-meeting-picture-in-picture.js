const { withAndroidManifest } = require("expo/config-plugins")

function configureMeetingPictureInPicture(manifest) {
  const activity = manifest.manifest.application?.[0]?.activity?.find((item) => item.$["android:name"] === ".MainActivity")
  if (!activity) throw new Error("找不到会议画中画的 MainActivity")
  activity.$["android:supportsPictureInPicture"] = "true"
  activity.$["android:resizeableActivity"] = "true"
  const changes = new Set((activity.$["android:configChanges"] || "").split("|").filter(Boolean))
  for (const value of ["screenSize", "smallestScreenSize", "screenLayout", "orientation"]) changes.add(value)
  activity.$["android:configChanges"] = [...changes].join("|")
  return manifest
}

module.exports = (config) => withAndroidManifest(config, (result) => {
  result.modResults = configureMeetingPictureInPicture(result.modResults)
  return result
})
module.exports.configureMeetingPictureInPicture = configureMeetingPictureInPicture
