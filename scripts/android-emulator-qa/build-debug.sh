#!/usr/bin/env bash
# Only use with a git archive; this does not sign a production artifact.
set -euo pipefail
qa=$1
test ! -e "$qa/src/.git"
cd "$qa/src/apps/mobile"
python3 - <<'PY'
import json
from pathlib import Path
p=Path('app.json')
d=json.loads(p.read_text()); e=d['expo']
e['name']='JupiterBD QA Offline'; e['slug']='jupiterbd-qa-offline'; e['scheme']='jupiterbd-qa-offline'
e['android']['package']='bd.jupiter.erp.qaoffline'
e['ios'].pop('bundleIdentifier',None)
e.pop('runtimeVersion',None)
e['updates']={'enabled':False}
e.get('extra',{}).pop('eas',None)
p.write_text(json.dumps(d))
PY
test -n "$GITHUB_SHA"
export EXPO_PUBLIC_SOURCE_SHA="$GITHUB_SHA"
npm ci --include=dev --no-audit --no-fund
npx expo prebuild --platform android --no-install
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost'   -addext 'extendedKeyUsage=serverAuth' -keyout "$qa/key.pem" -out "$qa/cert.pem"
python3 - "$qa/cert.pem" <<'PY'
import re
import shutil
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
root=Path('android/app/src/main')
raw=root/'res/raw'; raw.mkdir(parents=True,exist_ok=True)
shutil.copyfile(sys.argv[1],raw/'qa_local_ca.crt')
xml=root/'res/xml'; xml.mkdir(parents=True,exist_ok=True)
(xml/'qa_network.xml').write_text('<network-security-config><base-config cleartextTrafficPermitted="false"/><domain-config cleartextTrafficPermitted="false"><domain includeSubdomains="false">localhost</domain><trust-anchors><certificates src="@raw/qa_local_ca"/></trust-anchors></domain-config></network-security-config>')
file=root/'AndroidManifest.xml'
ns='http://schemas.android.com/apk/res/android'
ET.register_namespace('android',ns)
tree=ET.parse(file)
app=tree.getroot().find('application')
app.set('{'+ns+'}networkSecurityConfig','@xml/qa_network')
app.set('{'+ns+'}usesCleartextTraffic','false')
tree.write(file,encoding='utf-8',xml_declaration=True)
# Debug overlay manifests outrank src/main and enable cleartext in Expo's template.
for variant in ('debug','debugOptimized'):
    manifest=root.parent/variant/'AndroidManifest.xml'
    if not manifest.is_file(): continue
    overlay=ET.parse(manifest)
    overlay_app=overlay.getroot().find('application')
    if overlay_app is None: raise SystemExit(f'Unexpected {variant} manifest')
    overlay_app.set('{'+ns+'}usesCleartextTraffic','false')
    overlay.write(manifest,encoding='utf-8',xml_declaration=True)
main=list(root.glob('java/**/MainApplication.kt'))
if len(main)!=1: raise SystemExit('Expected one generated application')
text=main[0].read_text()
# SDK 57 uses ExpoReactHostFactory, not the legacy ReactNativeHost getter.
if text.count('ExpoReactHostFactory.getDefaultReactHost(')!=1 or re.search(r'\buseDevSupport\s*=',text):
    raise SystemExit('Refusing unknown Expo host: cannot disable Metro developer mode')
text,count=re.subn(r'(?m)^( +)context = applicationContext,$', r'\1context = applicationContext,\n\1useDevSupport = false,',text)
if count!=1: raise SystemExit('Refusing ambiguous Expo React host context')
main[0].write_text(text)
file=Path('android/app/build.gradle')
text=file.read_text()
text,count=re.subn(r'(?m)^react\s*\{\s*$', lambda m:m.group(0)+'\n    debuggableVariants = [] // Embed bundle in review-only debug APK',text,count=1)
if count!=1: raise SystemExit('Refusing unknown Expo Gradle template')
file.write_text(text)
PY
(cd android; ./gradlew --no-daemon :app:assembleDebug)
cp android/app/build/outputs/apk/debug/app-debug.apk "$qa/qa.apk"
unzip -l "$qa/qa.apk" | grep 'assets/index.android.bundle'
mkdir -p "$qa/evidence"
printf 'source=%s\nprofile=isolated debug overlay only\norigin=https://localhost:8443\n' "$GITHUB_SHA" > "$qa/evidence/provenance.txt"
sha256sum "$qa/qa.apk" >> "$qa/evidence/provenance.txt"
sha256sum app.json src/lib/api.ts android/app/src/main/AndroidManifest.xml android/app/src/main/res/xml/qa_network.xml android/app/build.gradle >> "$qa/evidence/provenance.txt"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Android SDK not set}}"
apkanalyzer="$(find -L "$sdk/cmdline-tools" -type f -name apkanalyzer -executable | sort -V | tail -1)"
test -n "$apkanalyzer"
test "$("$apkanalyzer" manifest application-id "$qa/qa.apk")" = bd.jupiter.erp.qaoffline
"$apkanalyzer" manifest print "$qa/qa.apk" | python3 -c '
import sys, xml.etree.ElementTree as ET
root=ET.parse(sys.stdin).getroot()
app=root.find("application")
ns="{http://schemas.android.com/apk/res/android}"
if app is None or app.get(ns+"usesCleartextTraffic")!="false" or not app.get(ns+"networkSecurityConfig"):
    raise SystemExit("Merged QA manifest does not assert scoped TLS and no cleartext")
' 
unzip -p "$qa/qa.apk" assets/index.android.bundle | strings > "$qa/bundle-strings"
grep -Fq 'https://localhost:8443' "$qa/bundle-strings"
rm "$qa/bundle-strings"
