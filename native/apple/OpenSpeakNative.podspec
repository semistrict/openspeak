Pod::Spec.new do |s|
  s.name         = 'OpenSpeakNative'
  s.version      = '0.1.0'
  s.summary      = 'Native Apple AVAudioEngine (24kHz PCM + AEC) and Keychain/Storage modules for OpenSpeak on macOS and iOS'
  s.homepage     = 'https://github.com/openspeak/openspeak'
  s.license      = 'MIT'
  s.authors      = { 'OpenSpeak Contributors' => 'oss@openspeak.dev' }
  s.source       = { :path => '.' }

  s.platforms    = { :ios => '15.1', :osx => '14.0' }
  s.swift_version = '5.9'

  s.source_files = 'Sources/**/*.{swift,m,h}'
  s.frameworks   = 'AVFoundation', 'AudioToolbox', 'Security'

  s.dependency 'React-Core'
end
