require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
 s.name = 'MagicChatRTCSystem'
 s.version = package['version']
 s.summary = 'System call controls for MagicChat'
 s.description = s.summary
 s.license = 'UNLICENSED'
 s.author = 'MagicChat'
 s.homepage = 'https://baizhi.cloud/'
 s.platforms = { :ios => '16.4' }
 s.swift_version = '5.9'
 s.source = { :path => '.' }
 s.static_framework = true
 s.dependency 'ExpoModulesCore'
 s.dependency 'livekit-react-native-webrtc'
 s.frameworks = 'CallKit', 'AVFAudio', 'PushKit', 'AVKit'
 s.source_files = '**/*.swift'
end
