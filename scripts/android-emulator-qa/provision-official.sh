#!/usr/bin/env bash
# Disposable GitHub runner only. Pin stable Linux x64 package records from Google's
# repository2-1.xml and sys-img/google_apis/sys-img2-1.xml, dated 2026-11-24.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
   "${GITHUB_REPOSITORY:-}" = jupiteronlinebd-oss/isp-erp &&
   "${GITHUB_REF:-}" = refs/heads/review/android-approved-049d0bf && $(uname -m) = x86_64 ]]
base=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}
sdk="$RUNNER_TEMP/jupiter-android-sdk"
mkdir "$sdk"
[[ -s $base/licenses/android-sdk-license ]]
source_manager=$(find -L "$base/cmdline-tools" -type f -name sdkmanager -executable | sort -V | tail -1)
[[ -n $source_manager ]]
source_tools=$(realpath "$(dirname "$source_manager")/..")
[[ -x $source_tools/bin/avdmanager && -d $source_tools/lib ]]
mkdir "$sdk/cmdline-tools"
# AVdManager infers the SDK root from its canonical tool path; do not symlink this directory.
cp -a "$source_tools" "$sdk/cmdline-tools/latest"
for path in platform-tools platforms build-tools licenses; do
  [[ -d $base/$path ]]
  ln -s "$base/$path" "$sdk/$path"
done
archive() {
  local folder=$1 file=$2 size=$3 checksum=$4 destination=$5 expected=$6 marker=$7
  local url="https://dl.google.com/android/repository/${folder}$file"
  local temporary="$sdk/$file"
  # No redirects/mirrors. Errors and partial/corrupt payloads abort before extracting.
  curl -fsS --proto '=https' --connect-timeout 20 --max-time 540 --retry 2 --retry-max-time 600 \
    --max-filesize "$size" -o "$temporary" "$url"
  [[ $(stat -c '%s' "$temporary") = "$size" ]]
  printf '%s  %s\n' "$checksum" "$temporary" | sha1sum --check --strict -
  unzip -tq "$temporary"
  mkdir -p "$destination"
  unzip -q "$temporary" -d "$destination"
  [[ -s "$destination/$expected/$marker" ]]
  rm -- "$temporary"
}
archive '' emulator-linux_x64-16970787.zip 350068887 5f7314368fc6c05c937f6991bb4106214dc389e7 "$sdk" emulator emulator
archive sys-img/google_apis/ x86_64-35_r09.zip 1738815903 0103e6dab21290c4b9d16550a3ce99476f884eef "$sdk/system-images/android-35/google_apis" x86_64 system.img
# Register emulator 37.3.10 from Google's exact stable package record as well.
cat > "$sdk/emulator/package.xml" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<common:repository xmlns:common="http://schemas.android.com/repository/android/common/01" xmlns:generic="http://schemas.android.com/repository/android/generic/01" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="emulator" obsolete="false">
    <type-details xsi:type="generic:genericDetailsType"/>
    <revision><major>37</major><minor>3</minor><micro>10</micro></revision>
    <display-name>Android Emulator</display-name>
  </localPackage>
</common:repository>
XML
# Local SDK registry record for the pinned, verified official API35 revision 9 archive above.
# sys-img2/01 type details match the exact Google repository record for this package.
image_dir="$sdk/system-images/android-35/google_apis/x86_64"
cat > "$image_dir/package.xml" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<sys:sdk-sys-img xmlns:sys="http://schemas.android.com/sdk/android/repo/sys-img2/01" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="system-images;android-35;google_apis;x86_64" obsolete="false">
    <type-details xsi:type="sys:sysImgDetailsType">
      <api-level>35</api-level>
      <tag><id>google_apis</id><display>Google APIs</display></tag>
      <vendor><id>google</id><display>Google Inc.</display></vendor>
      <abi>x86_64</abi>
    </type-details>
    <revision><major>9</major></revision>
    <display-name>Google APIs Intel x86_64 Atom System Image</display-name>
  </localPackage>
</sys:sdk-sys-img>
XML
[[ -x $sdk/emulator/emulator ]]
printf 'ANDROID_HOME=%s\nANDROID_SDK_ROOT=%s\n' "$sdk" "$sdk" >> "$GITHUB_ENV"
