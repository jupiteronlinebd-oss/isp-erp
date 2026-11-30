# Frozen synthetic release gates shared by GitHub and Cloudflare builds.
# Run from any directory; no Expo credentials, network or real APK needed.
Dir.chdir(File.expand_path('..', __dir__))
require 'yaml'
require 'open3'
require 'json'
require 'tmpdir'
sha = 'a' * 40
cases = [
  ['refs/heads/main', sha, sha, true],
  ['refs/heads/test/mobile-integrated-711-713-20261123', sha, sha, true],
  ['refs/heads/untrusted', sha, sha, false],
  ['refs/tags/main', sha, sha, false],
  ['refs/pull/806/merge', sha, sha, false],
  ['refs/heads/main', sha, 'b' * 40, false],
  ['refs/heads/main', sha, sha[0, 7], false],
  ['refs/heads/main', sha, '', false],
  ['refs/heads/main', sha, 'A' * 40, false]
]
workflows = {
  '.github/workflows/build-mobile-apk-local.yml' => 'android-local-apk',
  '.github/workflows/build-mobile-apk.yml' => 'android-eas-apk'
}
workflows.each do |path, job_name|
  workflow = YAML.safe_load(File.read(path))
  triggers = workflow.fetch('on') { workflow.fetch(true) }
  abort "Unexpected release triggers in #{path}" unless triggers.keys == ['workflow_dispatch']
  abort "Release SHA input must be required in #{path}" unless triggers.fetch('workflow_dispatch').fetch('inputs').fetch('expected_sha')['required'] == true
  abort "Release token permissions changed in #{path}" unless workflow['permissions'] == {'contents' => 'read'}
  abort "Release concurrency changed in #{path}" unless workflow['concurrency'] == {'group' => 'jupiterbd-mobile-eas-production', 'cancel-in-progress' => false}
  job = workflow.fetch('jobs').fetch(job_name)
  first = job.fetch('steps').first
  abort "Release guard must precede checkout and credentials in #{path}" unless first['name'] == 'Reject unapproved ref or unexpected SHA before any credential access' && first['uses'].nil?
  abort "Unexpected release guard environment in #{path}" unless first.fetch('env').keys == ['EXPECTED_SHA']
  cases.each do |ref, actual, expected, accept|
    _, status = Open3.capture2e({'GITHUB_REF' => ref, 'GITHUB_SHA' => actual, 'EXPECTED_SHA' => expected}, '/bin/bash', '-c', first.fetch('run'), unsetenv_others: true)
    abort "Release guard mismatch in #{path} for #{ref}: expected acceptance #{accept}" unless status.success? == accept
  end
end
cloud = YAML.safe_load(File.read('.github/workflows/build-mobile-apk.yml'))
steps = cloud.fetch('jobs').fetch('android-eas-apk').fetch('steps')
gate_index = steps.index { |s| s['name'] == 'Require new version and existing signer before artifact retention' }
upload_index = steps.index { |s| s['uses'] == 'actions/upload-artifact@v4' }
abort 'Cloud fallback gate must precede artifact upload' unless gate_index && upload_index && gate_index < upload_index
signer = 'f73260cc3780a78ea7450f043ad31f5071c353096bf09152cfadf7e47d22c75f'
good = {'sourceSha' => sha, 'versionCode' => '19', 'signatureVerified' => true, 'signingCertificateSha256' => [signer]}
fixtures = [
  [good, true],
  [good.merge('versionCode' => '18'), false],
  [good.merge('versionCode' => '19.5'), false],
  [good.merge('sourceSha' => 'b' * 40), false],
  [good.merge('signatureVerified' => false), false],
  [good.merge('signingCertificateSha256' => ['b' * 64]), false],
  [good.merge('signingCertificateSha256' => [signer, signer]), false]
]
Dir.mktmpdir do |dir|
  fixtures.each do |manifest, accept|
    File.write(File.join(dir, 'android-release.json'), JSON.generate(manifest))
    _, status = Open3.capture2e({'GITHUB_SHA' => sha}, '/bin/bash', '-c', steps.fetch(gate_index).fetch('run'), chdir: dir)
    abort "Cloud artifact gate mismatch: expected acceptance #{accept}" unless status.success? == accept
  end
end
puts "Manual release guards: #{cases.size * workflows.size} ref/SHA cases and #{fixtures.size} cloud artifact cases passed without credentials"
