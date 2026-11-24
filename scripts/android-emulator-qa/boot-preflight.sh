#!/usr/bin/env bash
# Run inside the same loopback-only namespace as the app smoke, before the build.
set -euo pipefail
evidence=$1
mkdir -p "$evidence"
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test -z "$(ip -4 route show)"
test -z "$(ip -6 route show)"
adb start-server
emulator -avd jupiter-qa -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
  -no-snapshot -wipe-data -netdelay none -netspeed full > "$evidence/boot-preflight.log" 2>&1 &
pid=$!
cleanup() { adb -s emulator-5554 emu kill >/dev/null 2>&1 || true; kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; adb kill-server || true; }
trap cleanup EXIT
ready() {
  for attempt in $(seq 1 150); do
    kill -0 "$pid" 2>/dev/null || return 1
    [[ $(timeout 5 adb -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true) = 1 ]] && return 0
    sleep 2
  done
  return 1
}
ready || { echo 'Android QA preflight: Android guest exited or did not boot' >&2; exit 1; }
[[ $(adb -s emulator-5554 shell getprop ro.build.version.sdk | tr -d '\r') = 35 ]]
[[ $(adb -s emulator-5554 shell getprop ro.product.cpu.abi | tr -d '\r') = x86_64 ]]
adb -s emulator-5554 shell 'ip -4 route show table all && ip -6 route show table all' > "$evidence/prebuild-guest-routes.txt"
! grep -Eq '^default([[:space:]]|$)' "$evidence/prebuild-guest-routes.txt"
printf 'API 35 x86_64 guest booted; no app installed.\n' > "$evidence/prebuild-guest-boot.txt"
