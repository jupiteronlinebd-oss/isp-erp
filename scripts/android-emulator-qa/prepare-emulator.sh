#!/usr/bin/env bash
# Dedicated disposable emulator only; never use a customer handset or shared runner.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/guest-route-guard.sh"
if [[ $# != 2 || ! $1 =~ ^emulator-[0-9]+$ || ! -r $2 ]]; then
  echo "Usage: prepare-emulator.sh emulator-NNNN /path/to/apk" >&2; exit 2
fi
command -v adb >/dev/null
SERIAL=$1
APK=$2
a() { timeout --kill-after=2s 15s adb -s "$SERIAL" "$@"; }
[[ "$(a shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(a shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
a shell cmd connectivity airplane-mode enable
a shell svc wifi disable
a shell svc data disable
assert_no_forwarding_default() {
  local routing
  routing=$(mktemp)
  if ! a shell 'ip -4 route show table all && ip -6 route show table all' > "$routing" ||
     ! guest_default_routes_are_offline "$routing"; then
    rm -f -- "$routing"
    echo 'Refusing APK: guest route verification failed' >&2
    return 3
  fi
  rm -f -- "$routing"
  [[ "$(a shell settings get global airplane_mode_on | tr -d '\r')" == 1 ]]
}
assert_no_forwarding_default
a reverse --remove-all
timeout --kill-after=2s 105s adb -s "$SERIAL" install "$APK"
assert_no_forwarding_default
echo 'Offline preconditions passed. No APK activity launched. See README before launch.'
