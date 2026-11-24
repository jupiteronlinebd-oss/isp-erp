#!/usr/bin/env bash
# Dedicated disposable emulator only; never use a customer handset or shared runner.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/guest-route-guard.sh"
source "$(dirname "${BASH_SOURCE[0]}")/guest-radio-guard.sh"
if [[ $# != 2 || ! $1 =~ ^emulator-[0-9]+$ || ! -r $2 ]]; then
  echo "Usage: prepare-emulator.sh emulator-NNNN /path/to/apk" >&2; exit 2
fi
command -v adb >/dev/null
SERIAL=$1
APK=$2
a() { timeout --kill-after=2s 8s adb -s "$SERIAL" "$@"; }
[[ "$(a shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(a shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
qa_disable_guest_radios "$SERIAL"
routing=$(mktemp)
trap 'rm -f -- "$routing"' EXIT
qa_await_offline_radios "$SERIAL" "$routing"
a reverse --remove-all
timeout --kill-after=2s 105s adb -s "$SERIAL" install "$APK"
qa_await_offline_radios "$SERIAL" "$routing"
echo 'Offline preconditions passed. No APK activity launched. See README before launch.'
