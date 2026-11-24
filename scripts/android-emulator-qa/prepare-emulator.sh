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
a() { timeout --kill-after=2s 8s adb -s "$SERIAL" "$@"; }
[[ "$(a shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(a shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
a shell cmd connectivity airplane-mode enable
a shell svc wifi disable
a shell svc data disable
routing=$(mktemp)
trap 'rm -f -- "$routing"' EXIT
probe() {
  local deadline=$1 remaining
  shift
  remaining=$((deadline-SECONDS))
  (( remaining > 0 )) || return 1
  (( remaining < 8 )) || remaining=8
  timeout --kill-after=2s "${remaining}s" adb -s "$SERIAL" "$@"
}
await_offline() {
  local deadline=$((SECONDS+45)) passes=0 airplane wifi
  while (( SECONDS < deadline )); do
    if ! airplane=$(probe "$deadline" shell settings get global airplane_mode_on) ||
       ! wifi=$(probe "$deadline" shell settings get global wifi_on) ||
       ! probe "$deadline" shell 'ip -4 route show table all && ip -6 route show table all' > "$routing"; then
      echo 'Refusing APK: ADB isolation query failed' >&2
      return 3
    fi
    if (( SECONDS < deadline )) && [[ ${airplane%$'\r'} == 1 && ${wifi%$'\r'} == 0 ]] &&
       guest_default_routes_are_offline "$routing"; then
      ((passes+=1))
      (( passes < 2 )) || return 0
    else
      passes=0
    fi
    sleep 1
  done
  echo 'Refusing APK: guest radios/routes did not converge offline' >&2
  return 3
}
await_offline
a reverse --remove-all
timeout --kill-after=2s 105s adb -s "$SERIAL" install "$APK"
await_offline
echo 'Offline preconditions passed. No APK activity launched. See README before launch.'
