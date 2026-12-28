require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))
Pod::Spec.new do |s|
  s.name = 'LinkMeInstallBridge'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = package['repository']['url']
  s.license = package['license']
  s.author = 'R-DEV'
  s.platform = :ios, '14.0'
  s.source = { :git => s.homepage + '.git', :tag => "v#{s.version}" }
  s.source_files = 'ios/*.m'
  s.dependency 'React-Core'
  if respond_to?(:spm_dependency, true)
    spm_dependency(s,
      url: 'https://github.com/r-dev-limited/li-nk.me-ios-sdk.git',
      requirement: {kind: 'exactVersion', version: '0.4.0'},
      products: ['LinkMeKit'])
    s.user_target_xcconfig = { 'OTHER_LDFLAGS' => '$(inherited) -ObjC -Wl,-u,_OBJC_CLASS_$_LinkMeInstall' }
  end
end
