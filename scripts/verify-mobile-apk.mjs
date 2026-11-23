// Inspect the actual EAS artifact before preserving it. This never signs an APK,
// changes credentials, publishes to R2, or asserts physical-device acceptance.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const APK_NAME = 'JupiterBD-ERP-Android.apk';
const MAX_APK_BYTES = 512 * 1024 * 1024;

export function validateBuild(raw, expectedSourceSha, app) {
  const android = (Array.isArray(raw) ? raw : [raw]).filter(item => item?.platform === 'ANDROID');
  if (android.length !== 1 || android[0].status !== 'FINISHED') throw Error('Exactly one completed Android EAS build is required.');
  const build = android[0];
  if (!/^[a-f0-9]{40}$/.test(expectedSourceSha || '') || build.gitCommitHash !== expectedSourceSha) {
    throw Error('APK build source SHA does not match this workflow.');
  }
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(build.id || '') || !/^[1-9]\d*$/.test(String(build.appBuildVersion || ''))) {
    throw Error('EAS build ID or Android version code is missing or invalid.');
  }
  if (app?.expo?.android?.package !== 'bd.jupiter.erp.mobile' || build.appVersion !== app.expo.version) {
    throw Error('The configured JupiterBD package/version does not match this build.');
  }
  const url = new URL(build.artifacts?.buildUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'expo.dev' || !url.pathname.startsWith('/artifacts/eas/') || url.username || url.password) {
    throw Error('An HTTPS Expo APK artifact URL is required.');
  }
  return build;
}

export async function findBuildTools(env = process.env) {
  for (const sdk of [...new Set([env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter(Boolean))]) {
    const root = join(sdk, 'build-tools');
    const versions = (await readdir(root).catch(() => [])).filter(name => /^\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const version of versions) {
      const tools = { apksigner: join(root, version, 'apksigner'), aapt: join(root, version, 'aapt'), version };
      try {
        await Promise.all([access(tools.apksigner, constants.X_OK), access(tools.aapt, constants.X_OK)]);
        return tools;
      } catch { /* Try the next installed stable Android build-tools version. */ }
    }
  }
  throw Error('Android SDK apksigner and aapt are required in ANDROID_HOME or ANDROID_SDK_ROOT; no artifact was verified.');
}

export function parseBadging(output) {
  const line = output.split(/\r?\n/).find(item => item.startsWith('package: '));
  if (!line) throw Error('The downloaded file has no readable Android package manifest.');
  const values = Object.fromEntries([...line.matchAll(/([\w]+)='([^']*)'/g)].map(match => [match[1], match[2]]));
  if (!values.name || !/^[1-9]\d*$/.test(values.versionCode || '') || !values.versionName) throw Error('Incomplete APK package/version metadata.');
  return { packageName: values.name, versionCode: values.versionCode, versionName: values.versionName };
}

export function parseCertificateDigests(output) {
  // apksigner emits either numbered signers or SDK-range labels for signing
  // certificate rotation, including Android preview '(dev release=true)' labels.
  // Source stamps and public keys are not signers.
  // SDK 37.0.0 prefixes signers with the scheme (e.g. V2 Signer: or
  // V3.0 Signer:) rather than "Signer #1". Never accept Source Stamp or
  // public-key digests as APK signing certificates.
  const digests = [...output.matchAll(/^(?:Signer (?:#\d+|\(minSdkVersion=\d+(?: \(dev release=true\))?(?:,\s*maxSdkVersion=\d+)?\))|V(?:1|2|3(?:\.\d+)?|4)(?: Hybrid (?:Classical|PQC))? Signer:) certificate SHA-256 digest: ([a-f0-9]{64})\s*$/gmi)]
    .map(match => match[1].toLowerCase());
  if (!digests.length) throw Error('apksigner did not report any signer certificate SHA-256 fingerprints.');
  return [...new Set(digests)];
}

export function inspectApk(apk, tools, build) {
  const options = { encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 };
  // A nonzero exit aborts the workflow; a printable certificate alone is not
  // evidence of a valid signature. No signing/private-key command is invoked.
  const signature = execFileSync(tools.apksigner, ['verify', '--verbose', '--print-certs', apk], options);
  const signingCertificateSha256 = parseCertificateDigests(signature);
  const metadata = parseBadging(execFileSync(tools.aapt, ['dump', 'badging', apk], options));
  if (metadata.packageName !== 'bd.jupiter.erp.mobile' || metadata.versionCode !== String(build.appBuildVersion) || metadata.versionName !== build.appVersion) {
    throw Error('Downloaded APK package/version does not match the completed EAS build.');
  }
  return { ...metadata, signingCertificateSha256, signatureVerified: true, androidBuildToolsVersion: tools.version };
}

export async function downloadApk(url, destination) {
  // Check every redirect so HTTPS cannot silently downgrade. No credentials are
  // sent to the artifact host. EAS controls the initial URL and its CDN redirect.
  let current = new URL(url);
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  let response;
  for (let redirect = 0; redirect <= 5; redirect++) {
    if (current.protocol !== 'https:' || current.username || current.password) throw Error('APK download must remain HTTPS.');
    response = await fetch(current, { redirect: 'manual', signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || redirect === 5) throw Error('APK artifact redirect is missing or excessive.');
    current = new URL(location, current);
  }
  if (!response?.ok || !response.body) throw Error(`APK download failed (HTTP ${response?.status || 'unknown'}).`);
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const measure = new Transform({ transform(chunk, _encoding, callback) {
    sizeBytes += chunk.length;
    if (sizeBytes > MAX_APK_BYTES) return callback(Error('APK exceeds the 512 MiB artifact limit.'));
    hash.update(chunk); callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), measure, createWriteStream(destination, { flags: 'wx' }), { signal });
  if (sizeBytes < 1024) throw Error('The artifact is too small to be an Android application.');
  return { sizeBytes, sha256: hash.digest('hex') };
}

async function main() {
  const tools = await findBuildTools();
  if (process.argv[2] === '--check-tools') {
    console.log(`Android SDK build tools ${tools.version}: apksigner and aapt are available.`);
    return;
  }
  if (process.argv.length > 2) throw Error('Usage: verify-mobile-apk.mjs [--check-tools] (run from apps/mobile).');
  const build = validateBuild(JSON.parse(await readFile('eas-build.json', 'utf8')), process.env.EXPECTED_SOURCE_SHA,
    JSON.parse(await readFile('app.json', 'utf8')));
  const temporary = await mkdtemp(resolve('.apk-verification-'));
  try {
    const artifact = join(temporary, APK_NAME);
    const digest = await downloadApk(build.artifacts.buildUrl, artifact);
    const inspected = inspectApk(artifact, tools, build);
    const release = {
      sourceSha: build.gitCommitHash, easBuildId: build.id,
      version: inspected.versionName, versionCode: inspected.versionCode,
      apkUrl: build.artifacts.buildUrl,
      buildUrl: `https://expo.dev/accounts/jupiterbd/projects/jupiterbd-erp-mobile/builds/${build.id}`,
      apkFile: APK_NAME, ...digest, ...inspected, verifiedAt: new Date().toISOString(),
    };
    await rename(artifact, resolve(APK_NAME));
    await writeFile('android-release.json', JSON.stringify(release, null, 2) + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) {
      await writeFile(process.env.GITHUB_STEP_SUMMARY,
        `### Verified Android build artifact\nSource: \`${release.sourceSha}\`\n\n` +
        `Package: \`${release.packageName}\` · Version: ${release.version} (${release.versionCode})\n\n` +
        `APK: \`${basename(release.apkFile)}\` · ${release.sizeBytes} bytes\n\nSHA-256: \`${release.sha256}\`\n\n` +
        `Signer certificate SHA-256: ${release.signingCertificateSha256.map(value => '\`' + value + '\`').join(', ')}\n\n` +
        `[EAS APK](${release.apkUrl}) · [Build details](${release.buildUrl})\n\n` +
        'The workflow artifact contains the verified APK and its manifest. ERP download publication and physical-device acceptance remain separate release gates.\n',
        { flag: 'a' });
    }
    console.log(`Verified ${APK_NAME}: ${release.packageName}, versionCode ${release.versionCode}, SHA-256 ${release.sha256}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`APK verification failed: ${error.message}`); process.exitCode = 1; });
}
