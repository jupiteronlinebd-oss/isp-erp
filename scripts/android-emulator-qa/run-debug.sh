#!/usr/bin/env bash
# Requires a new network namespace with loopback as the only interface.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/guest-route-guard.sh"
source "$(dirname "${BASH_SOURCE[0]}")/guest-radio-guard.sh"
qa=$1
scripts=$2
mkdir -p "$qa/evidence"
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
ip -o link show > "$qa/evidence/network-namespace.txt"
adb_limit() { local limit=$1; shift; timeout --kill-after=2s "$limit" adb "$@"; }
emulator_pid=
fixture_pid=
cleanup() {
  if test -n "$fixture_pid"; then kill "$fixture_pid" 2>/dev/null || true; fi
  adb_limit 6s -s emulator-5554 reverse --remove-all 2>/dev/null || true
  if [[ -n $emulator_pid ]]; then
    kill -TERM "$emulator_pid" 2>/dev/null || true
    for ((i=0;i<5;i++)); do
      kill -0 "$emulator_pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$emulator_pid" 2>/dev/null || true
    if ! kill -0 "$emulator_pid" 2>/dev/null; then wait "$emulator_pid" 2>/dev/null || true; fi
  fi
  adb_limit 6s kill-server || true
}
trap cleanup EXIT
phase() { printf '%s\n' "$1" | tee -a "$qa/evidence/ui-guest-status.txt"; }
phase 'Starting one isolated official Android guest'
adb_limit 15s start-server
emulator -avd jupiter-qa -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
  -no-snapshot -wipe-data -netdelay none -netspeed full > "$qa/evidence/emulator.log" 2>&1 &
emulator_pid=$!
ready() {
  local end=$((SECONDS+300))
  while (( SECONDS < end )); do
    kill -0 "$emulator_pid" 2>/dev/null || return 1
    [[ $(adb_limit 5s -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true) = 1 ]] && return 0
    sleep 2
  done
  return 1
}
ready || { echo 'Synthetic UI guest did not boot by deadline' >&2; exit 1; }
[[ $(adb_limit 8s -s emulator-5554 shell getprop ro.build.version.sdk | tr -d '\r') = 35 ]]
[[ $(adb_limit 8s -s emulator-5554 shell getprop ro.product.cpu.abi | tr -d '\r') = x86_64 ]]
for package in bd.jupiter.erp.qaoffline bd.jupiter.erp.mobile; do
  packages=$(adb_limit 10s -s emulator-5554 shell pm list packages "$package")
  if grep -Fxq "package:$package" <<<"${packages//$'\r'/}"; then
    echo 'Refusing QA: application package already present in fresh guest' >&2
    exit 1
  fi
done
phase 'Booted Android API 35 x86_64; no app installed'
# This independently checks virtual guest identity plus Android boot, two
# offline samples before/after APK installation. It never launches the APK.
bash "$scripts/prepare-emulator.sh" emulator-5554 "$qa/qa.apk"
phase 'QA APK installed only after safe guest radio and route receipts'
python3 "$scripts/fixture.py" --cert "$qa/cert.pem" --key "$qa/key.pem" &
fixture_pid=$!
for n in $(seq 1 15); do
  curl -fsS --max-time 4 --cacert "$qa/cert.pem" https://localhost:8443/api/mobile/display-copy >/dev/null && break
  sleep 1
done
curl -fsS --max-time 4 --cacert "$qa/cert.pem" https://localhost:8443/api/mobile/display-copy >/dev/null
adb_limit 15s -s emulator-5554 reverse tcp:8443 tcp:8443
adb_limit 15s -s emulator-5554 reverse --list | tee "$qa/evidence/adb-reverse.txt"
test "$(adb_limit 15s -s emulator-5554 reverse --list | grep -c tcp:8443)" = 1
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
qa_await_offline_radios emulator-5554 "$qa/evidence/prelaunch-guest-routes.txt"
phase 'Guest radio and route checks passed immediately before synthetic launch'
ap=bd.jupiter.erp.qaoffline
adb_limit 15s -s emulator-5554 shell pm path "$ap"
packages=$(adb_limit 15s -s emulator-5554 shell pm list packages bd.jupiter.erp.mobile)
if grep -Fxq 'package:bd.jupiter.erp.mobile' <<<"${packages//$'\r'/}"; then
  echo 'Refusing QA: production app package present' >&2
  exit 1
fi
adb_limit 15s -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_COARSE_LOCATION
adb_limit 15s -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_FINE_LOCATION
adb_limit 15s -s emulator-5554 shell cmd location set-location-enabled true
adb_limit 15s -s emulator-5554 emu geo fix 90.1 23.5
# Do not block on ActivityManager's window-drawn timing (-W). The UI smoke
# independently requires the actual login/dashboard/portal screens to appear.
adb_limit 30s -s emulator-5554 shell am start "$ap/.MainActivity" | tee "$qa/evidence/launch.txt"
if grep -Eiq '(^Error|^Exception|unable to resolve)' "$qa/evidence/launch.txt"; then
  echo 'Synthetic activity launch rejected' >&2; exit 1
fi
phase 'Synthetic activity launch requested; awaiting actual UI evidence'
python3 "$scripts/ui-smoke.py" "$qa/evidence"
adb_limit 15s -s emulator-5554 shell pidof "$ap"
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
qa_await_offline_radios emulator-5554 "$qa/evidence/emulator-routes.txt"
phase 'Synthetic UI and final independent guest isolation checks passed'
