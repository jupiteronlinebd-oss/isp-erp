#!/usr/bin/env bash
# Run inside the same loopback-only namespace as the app smoke, before the build.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/guest-route-guard.sh"
evidence=$1
mkdir -p "$evidence"
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
status() { printf '%s\n' "$1" | tee -a "$evidence/prebuild-guest-status.txt"; }
adb_limit() { local limit=$1; shift; timeout --kill-after=2s "$limit" adb "$@"; }
pid=
cleanup() {
  if [[ -n $pid ]]; then
    adb_limit 5s -s emulator-5554 emu kill >/dev/null 2>&1 || true
    kill -TERM "$pid" 2>/dev/null || true
    for (( i=0; i<5; i++ )); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$pid" 2>/dev/null || true
    # Never wait indefinitely on a stuck hypervisor process.
    if ! kill -0 "$pid" 2>/dev/null; then wait "$pid" 2>/dev/null || true; fi
  fi
  adb_limit 5s kill-server >/dev/null 2>&1 || true
}
trap cleanup EXIT
status 'Starting isolated ADB'
adb_limit 15s start-server || { status 'ADB start-server failed or timed out'; exit 1; }
emulator -avd jupiter-qa -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
  -no-snapshot -wipe-data -netdelay none -netspeed full > "$evidence/boot-preflight.log" 2>&1 &
pid=$!
status 'Waiting up to 300 seconds for official isolated Android guest'
ready() {
  local end=$((SECONDS+300))
  while (( SECONDS < end )); do
    kill -0 "$pid" 2>/dev/null || { status 'Emulator exited before boot'; return 1; }
    [[ $(adb_limit 5s -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true) = 1 ]] && return 0
    sleep 2
  done
  status 'Guest boot deadline exceeded'
  return 1
}
ready || exit 1
status 'Validating guest version, architecture, and no forwarding default routes'
[[ $(adb_limit 8s -s emulator-5554 shell getprop ro.build.version.sdk | tr -d '\r') = 35 ]]
[[ $(adb_limit 8s -s emulator-5554 shell getprop ro.product.cpu.abi | tr -d '\r') = x86_64 ]]
adb_limit 8s -s emulator-5554 shell cmd connectivity airplane-mode enable
adb_limit 8s -s emulator-5554 shell svc wifi disable
adb_limit 8s -s emulator-5554 shell svc data disable
[[ $(adb_limit 8s -s emulator-5554 shell settings get global airplane_mode_on | tr -d '\r') = 1 ]]
if ! adb_limit 10s -s emulator-5554 shell 'ip -4 route show table all && ip -6 route show table all' > "$evidence/prebuild-guest-routes.txt"; then
  status 'Guest route query failed; refusing app build'
  exit 1
fi
if ! guest_default_routes_are_offline "$evidence/prebuild-guest-routes.txt"; then
  status 'Unexpected guest default route; refusing app build'
  exit 1
fi
printf 'API 35 x86_64 guest booted; no app installed.\n' > "$evidence/prebuild-guest-boot.txt"
