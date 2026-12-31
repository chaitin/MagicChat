Pod::Spec.new do |s|
  s.name = 'MagicChatSDKBridge'
  s.version = '1.0.0'
  s.summary = 'MagicChat 原生引擎桥接'
  s.license = 'UNLICENSED'
  s.author = 'MagicChat'
  s.homepage = 'https://baizhi.cloud/'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'SDWebImageWebPCoder', '~> 0.14.6'
  s.source_files = '*.swift', 'sdk/Sources/MagicChatSDK/**/*.swift'
  s.vendored_frameworks = 'sdk/MagicChatCore.xcframework'
  s.libraries = 'sqlite3'
  s.frameworks = 'Security', 'SystemConfiguration', 'Network'
end
