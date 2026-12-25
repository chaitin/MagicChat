require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name = 'MagicChatDigitInput'
  s.version = package['version']
  s.summary = '验证码输入前的数字过滤'
  s.license = 'UNLICENSED'
  s.author = 'MagicChat'
  s.homepage = 'https://baizhi.cloud/'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'React-Core/RCTTextHeaders'
  s.source_files = '**/*.{h,m,swift}'
end
