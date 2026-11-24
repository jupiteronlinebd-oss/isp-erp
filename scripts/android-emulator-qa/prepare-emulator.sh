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
check_offline() {
  local stage=$1
  if ! qa_await_offline_radios "$SERIAL" "$routing"; then
    # Android may restore its airplane-mode Wi-Fi override during fresh boot
    # or APK installation. Only retry that exact state in the isolated namespace.
    # Never accept wifi_on=2, and require the same two stable offline samples.
    host_namespace_is_loopback_only || return 3
    [[ "$(a shell settings get global airplane_mode_on | tr -d '\r')" == 1 ]] || return 3
    [[ "$(a shell settings get global wifi_on | tr -d '\r')" == 2 ]] || return 3
    printf 'Guest Wi-Fi override persisted %s; retrying radio disable once\n' "$stage"
    qa_disable_guest_radios "$SERIAL" || return 3
    qa_await_offline_radios "$SERIAL" "$routing" || return 3
  fi
}
check_offline 'before install'
a reverse --remove-all
timeout --kill-after=2s 105s adb -s "$SERIAL" install "$APK"
check_offline 'after install'
echo 'Offline preconditions passed. No APK activity launched. See README before launch.'
