#!/usr/bin/env bash
# Dedicated disposable emulator only; never use a customer handset or shared runner.
set -euo pipefail
if [[ $# != 2 || ! $1 =~ ^emulator-[0-9]+$ || ! -r $2 ]]; then
  echo "Usage: prepare-emulator.sh emulator-NNNN /path/to/apk" >&2; exit 2
fi
command -v adb >/dev/null
SERIAL=$1
APK=$2
a() { adb -s "$SERIAL" "$@"; }
[[ "$(a shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(a shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
a shell cmd connectivity airplane-mode enable
a shell svc wifi disable
a shell svc data disable
assert_no_default() {
  local routing
  routing="$(a shell 'ip -4 route show table all && ip -6 route show table all')"
  if grep -Eq '^default([[:space:]]|$)' <<<"$routing"; then
    echo 'Refusing to run APK: emulator still has an IPv4 or IPv6 default route' >&2
    exit 3
  fi
  [[ "$(a shell settings get global airplane_mode_on | tr -d '\r')" == 1 ]]
}
assert_no_default
a reverse --remove-all
a install "$APK"
assert_no_default
echo 'Offline preconditions passed. No APK activity launched. See README before launch.'
