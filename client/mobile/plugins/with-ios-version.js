const { IOSConfig, withXcodeProject } = require("expo/config-plugins")

module.exports = function withIosVersion(config) {
  return withXcodeProject(config, (projectConfig) => {
    const project = projectConfig.modResults
    const projectName = IOSConfig.XcodeUtils.getProjectName(
      projectConfig.modRequest.projectRoot
    )
    const { target } = IOSConfig.XcodeUtils.getApplicationNativeTarget({
      project,
      projectName,
    })
    const configurations = IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
      project,
      target.buildConfigurationList
    )
    for (const [, configuration] of configurations) {
      configuration.buildSettings.MARKETING_VERSION =
        IOSConfig.Version.getVersion(projectConfig)
      configuration.buildSettings.CURRENT_PROJECT_VERSION =
        IOSConfig.Version.getBuildNumber(projectConfig)
    }
    return projectConfig
  })
}
