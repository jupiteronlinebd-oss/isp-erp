// Isolated verifier regressions: synthetic downloads and SDK command doubles only.
// This test never contacts Expo/production or verifies a real release APK.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { downloadApk, findBuildTools, inspectApk, parseBadging, parseCertificateDigests, validateBuild } from './verify-mobile-apk.mjs';

const temporary = await mkdtemp(join(tmpdir(), 'jupiter-apk-verifier-test-'));
const originalFetch = globalThis.fetch;
const noNetwork = async () => { throw Error('Network access is disabled in artifact verifier tests.'); };
globalThis.fetch = noNetwork;
after(async () => { globalThis.fetch = originalFetch; await rm(temporary, { recursive: true, force: true }); });

const sourceSha = 'a'.repeat(40);
const certificate = 'b'.repeat(64);
const artifactUrl = 'https://expo.dev/artifacts/eas/test-only.apk';
const build = {
  platform: 'ANDROID', status: 'FINISHED', gitCommitHash: sourceSha,
  id: '11111111-2222-4333-8444-555555555555', appVersion: '1.0.0', appBuildVersion: '7',
  artifacts: { buildUrl: artifactUrl },
};
const app = { expo: { version: '1.0.0', android: { package: 'bd.jupiter.erp.mobile' } } };
const badging = "package: name='bd.jupiter.erp.mobile' versionCode='7' versionName='1.0.0' platformBuildVersionName='16'\n";
const signature = `Verifies\nSigner #1 certificate SHA-256 digest: ${certificate}\n`;
const syntheticApk = join(temporary, 'synthetic-only.apk');
await writeFile(syntheticApk, 'A placeholder read only by SDK command doubles, never a release APK.');

test('build provenance requires one finished Android build and the exact workflow SHA', () => {
  assert.equal(validateBuild([build], sourceSha, app), build);
  for (const raw of [null, [], [build, build], { ...build, platform: 'IOS' }, { ...build, status: 'ERRORED' }, { ...build, status: 'IN_PROGRESS' }]) {
    assert.throws(() => validateBuild(raw, sourceSha, app), /completed Android EAS build/);
  }
  for (const expected of ['', 'a'.repeat(39), 'c'.repeat(40), sourceSha.toUpperCase()]) {
    assert.throws(() => validateBuild(build, expected, app), /source SHA/);
  }
  assert.throws(() => validateBuild({ ...build, gitCommitHash: 'c'.repeat(40) }, sourceSha, app), /source SHA/);
});

test('build identity, configured package/version and artifact URL fail closed', () => {
  for (const changes of [{ id: '-'.repeat(36) }, { appBuildVersion: '0' }, { appBuildVersion: '7.1' }, { appBuildVersion: undefined }]) {
    assert.throws(() => validateBuild({ ...build, ...changes }, sourceSha, app), /build ID or Android version code/);
  }
  assert.throws(() => validateBuild(build, sourceSha, { expo: { ...app.expo, android: { package: 'bd.other.mobile' } } }), /package\/version/);
  assert.throws(() => validateBuild({ ...build, appVersion: '2.0.0' }, sourceSha, app), /package\/version/);
  for (const url of [undefined, 'http://expo.dev/artifacts/eas/test.apk', 'https://expo.dev.example.test/artifacts/eas/test.apk', 'https://expo.dev/accounts/test.apk', 'https://user:password@expo.dev/artifacts/eas/test.apk']) {
    assert.throws(() => validateBuild({ ...build, artifacts: { buildUrl: url } }, sourceSha, app));
  }
});

test('APK metadata parsers reject malformed manifests and absent SHA-256 certificates', () => {
  assert.deepEqual(parseBadging(badging), { packageName: 'bd.jupiter.erp.mobile', versionCode: '7', versionName: '1.0.0' });
  for (const output of ['<html>Access denied</html>', "package: name='bd.jupiter.erp.mobile'", badging.replace("versionCode='7'", "versionCode='0'"), badging.replace("versionName='1.0.0'", "versionName=''")]) {
    assert.throws(() => parseBadging(output));
  }
  assert.deepEqual(parseCertificateDigests(signature + signature), [certificate]);
  assert.deepEqual(parseCertificateDigests(signature.toUpperCase()), [certificate]);
  // Newer apksigner can label signers with the Android API range when
  // validating APK signing-key rotation. The real signer must be accepted.
  const sdkRangeSigner = `Signer (minSdkVersion=24, maxSdkVersion=32) certificate SHA-256 digest: ${certificate}\n`;
  assert.deepEqual(parseCertificateDigests(sdkRangeSigner), [certificate]);
  assert.deepEqual(parseCertificateDigests(`Signer (minSdkVersion=33) certificate SHA-256 digest: ${certificate}\n`), [certificate]);
  // AOSP apksigner 37+ prints '(dev release=true)' for preview Android
  // signing-key rotation ranges; the completed EAS APK must not fail parsing.
  assert.deepEqual(parseCertificateDigests(`Signer (minSdkVersion=34 (dev release=true), maxSdkVersion=37) certificate SHA-256 digest: ${certificate}\n`), [certificate]);
  assert.deepEqual(parseCertificateDigests(`Signer (minSdkVersion=35 (dev release=true)) certificate SHA-256 digest: ${certificate}\n`), [certificate]);

  assert.deepEqual(parseCertificateDigests(signature + sdkRangeSigner), [certificate]);
  // Android build-tools 37.0.0 uses versioned signer labels. These are
  // signing-certificate fingerprints, not source stamps/public keys.
  for (const label of ['V2 Signer:', 'V3.0 Signer:', 'V3.1 Signer:', 'V3.2 Hybrid Classical Signer:', 'V3.2 Hybrid PQC Signer:']) {
    assert.deepEqual(parseCertificateDigests(`${label} certificate SHA-256 digest: ${certificate}\\n`), [certificate]);
    assert.throws(() => parseCertificateDigests(`${label} public key SHA-256 digest: ${certificate}\\n`), /SHA-256 fingerprints/);
  }
  assert.throws(() => parseCertificateDigests(`Source Stamp V3.0 Signer: certificate SHA-256 digest: ${certificate}\\n`), /SHA-256 fingerprints/);

  // A source-stamp certificate or public-key digest cannot substitute for
  // a signer certificate, including when their fingerprints look plausible.
  assert.throws(() => parseCertificateDigests(`Source Stamp Signer certificate SHA-256 digest: ${certificate}\n`), /SHA-256 fingerprints/);
  assert.throws(() => parseCertificateDigests(`Signer #1 public key SHA-256 digest: ${certificate}\n`), /SHA-256 fingerprints/);
  assert.throws(() => parseCertificateDigests(`Signer (unexpected=24) certificate SHA-256 digest: ${certificate}\n`), /SHA-256 fingerprints/);
  for (const output of ['', 'DOES NOT VERIFY', `Signer #1 certificate SHA-1 digest: ${'a'.repeat(40)}`, signature.replace(certificate, certificate.slice(1))]) {
    assert.throws(() => parseCertificateDigests(output), /SHA-256 fingerprints/);
  }
});

async function commandDouble(path, expectedArgs, output, exitCode = 0) {
  // execFileSync must invoke only the verification/read commands, with no shell.
  const code = '#!/usr/bin/env node\n' +
    `require('node:assert/strict').deepEqual(process.argv.slice(2), ${JSON.stringify(expectedArgs)});\n` +
    `process.stdout.write(${JSON.stringify(output)});\nprocess.exitCode = ${exitCode};\n`;
  await writeFile(path, code);
  await chmod(path, 0o700);
}

async function sdkDoubles({ badge = badging, cert = signature, exitCode = 0 } = {}) {
  const root = await mkdtemp(join(temporary, 'sdk-'));
  const directory = join(root, 'build-tools', '35.0.0');
  await mkdir(directory, { recursive: true });
  const tools = { apksigner: join(directory, 'apksigner'), aapt: join(directory, 'aapt'), version: '35.0.0' };
  await commandDouble(tools.apksigner, ['verify', '--verbose', '--print-certs', syntheticApk], cert, exitCode);
  await commandDouble(tools.aapt, ['dump', 'badging', syntheticApk], badge);
  return { root, tools };
}

test('SDK discovery rejects missing tools and finds a complete installed version', async () => {
  await assert.rejects(findBuildTools({}), /apksigner and aapt are required/);
  const { root, tools } = await sdkDoubles();
  await mkdir(join(root, 'build-tools', '37.0.0'), { recursive: true });
  assert.deepEqual(await findBuildTools({ ANDROID_HOME: root }), tools);
  await rm(tools.apksigner);
  await assert.rejects(findBuildTools({ ANDROID_HOME: root }), /apksigner and aapt are required/);
});

test('inspection requires successful signature verification plus matching binary identity (SDK doubles)', async () => {
  const { tools } = await sdkDoubles();
  const result = inspectApk(syntheticApk, tools, build);
  assert.equal(result.signatureVerified, true);
  assert.deepEqual(result.signingCertificateSha256, [certificate]);
  assert.equal(result.packageName, app.expo.android.package);
  assert.equal(result.versionCode, '7');
  const failedSigner = await sdkDoubles({ exitCode: 1 });
  assert.throws(() => inspectApk(syntheticApk, failedSigner.tools, build), error => error.status === 1);
  const missingCertificate = await sdkDoubles({ cert: 'Verifies\n' });
  assert.throws(() => inspectApk(syntheticApk, missingCertificate.tools, build), /SHA-256 fingerprints/);
  for (const badge of [badging.replace('bd.jupiter.erp.mobile', 'bd.other.mobile'), badging.replace("versionCode='7'", "versionCode='3'"), badging.replace("versionName='1.0.0'", "versionName='2.0.0'")]) {
    const wrongIdentity = await sdkDoubles({ badge });
    assert.throws(() => inspectApk(syntheticApk, wrongIdentity.tools, build), /package\/version does not match/);
  }
});

test('download hashes and preserves actual bytes, and rejects a manifest-sized response', async () => {
  try {
    const bytes = Buffer.alloc(2048, 0x5a);
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), artifactUrl);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers, undefined); // No Expo token/credentials forwarded.
      return new Response(bytes);
    };
    const destination = join(temporary, 'downloaded-fixture.apk');
    assert.deepEqual(await downloadApk(artifactUrl, destination), { sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    assert.deepEqual(await readFile(destination), bytes);
    globalThis.fetch = async () => new Response(Buffer.alloc(402, 0x20));
    await assert.rejects(downloadApk(artifactUrl, join(temporary, 'manifest-only.apk')), /too small/);
  } finally { globalThis.fetch = noNetwork; }
});

test('download rejects HTTPS downgrade, redirect credentials and unbounded redirects', async () => {
  try {
    for (const location of ['http://cdn.example.test/artifact.apk', 'https://user:password@cdn.example.test/artifact.apk']) {
      let calls = 0;
      globalThis.fetch = async () => { calls++; return new Response(null, { status: 302, headers: { location } }); };
      await assert.rejects(downloadApk(artifactUrl, join(temporary, 'unsafe.apk')), /remain HTTPS/);
      assert.equal(calls, 1, 'An unsafe redirect must never be requested.');
    }
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(null, { status: 302, headers: { location: artifactUrl } }); };
    await assert.rejects(downloadApk(artifactUrl, join(temporary, 'redirect-loop.apk')), /redirect is missing or excessive/);
    assert.equal(calls, 6, 'The artifact redirect chain must remain bounded.');
  } finally { globalThis.fetch = noNetwork; }
});

test('HTTP and interrupted-stream failures cannot produce verified download metadata', async () => {
  try {
    globalThis.fetch = async () => new Response('Forbidden', { status: 403 });
    await assert.rejects(downloadApk(artifactUrl, join(temporary, 'forbidden.apk')), /HTTP 403/);
    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.error(Error('Synthetic connection interrupted')); } }));
    await assert.rejects(downloadApk(artifactUrl, join(temporary, 'interrupted.apk')), /Synthetic connection interrupted/);
  } finally { globalThis.fetch = noNetwork; }
});
