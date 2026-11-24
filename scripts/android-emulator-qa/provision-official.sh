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
for path in cmdline-tools platform-tools platforms build-tools licenses; do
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
[[ -x $sdk/emulator/emulator ]]
printf 'ANDROID_HOME=%s\nANDROID_SDK_ROOT=%s\n' "$sdk" "$sdk" >> "$GITHUB_ENV"
