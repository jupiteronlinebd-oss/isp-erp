#!/usr/bin/env bash
# Requires a new network namespace with loopback as the only interface.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/guest-route-guard.sh"
qa=$1
scripts=$2
mkdir -p "$qa/evidence"
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
ip -o link show > "$qa/evidence/network-namespace.txt"
adb_limit() { local limit=$1; shift; timeout --kill-after=2s "$limit" adb "$@"; }
adb_limit 15s start-server
emulator -avd jupiter-qa -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect   -no-snapshot -wipe-data -netdelay none -netspeed full > "$qa/evidence/emulator.log" 2>&1 &
emulator_pid=$!
fixture_pid=
cleanup() {
  if test -n "$fixture_pid"; then kill "$fixture_pid" 2>/dev/null || true; fi
  adb_limit 6s -s emulator-5554 reverse --remove-all 2>/dev/null || true
  kill -TERM "$emulator_pid" 2>/dev/null || true
  for ((i=0;i<5;i++)); do
    kill -0 "$emulator_pid" 2>/dev/null || break
    sleep 1
  done
  kill -KILL "$emulator_pid" 2>/dev/null || true
  if ! kill -0 "$emulator_pid" 2>/dev/null; then wait "$emulator_pid" 2>/dev/null || true; fi
  adb_limit 6s kill-server || true
}
trap cleanup EXIT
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
bash "$scripts/prepare-emulator.sh" emulator-5554 "$qa/qa.apk"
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
route_receipt() {
  local output=$1
  if ! adb_limit 15s -s emulator-5554 shell 'ip -4 route show table all && ip -6 route show table all' > "$output"; then
    echo 'Guest route query failed; refusing QA' >&2
    return 1
  fi
  guest_default_routes_are_offline "$output"
}
route_receipt "$qa/evidence/prelaunch-guest-routes.txt"
ap=bd.jupiter.erp.qaoffline
adb_limit 15s -s emulator-5554 shell pm path "$ap"
test -z "$(adb_limit 15s -s emulator-5554 shell pm path bd.jupiter.erp.mobile 2>/dev/null || true)"
adb_limit 15s -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_COARSE_LOCATION
adb_limit 15s -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_FINE_LOCATION
adb_limit 15s -s emulator-5554 shell cmd location set-location-enabled true
adb_limit 15s -s emulator-5554 emu geo fix 90.1 23.5
adb_limit 15s -s emulator-5554 shell am start -W "$ap/.MainActivity" | tee "$qa/evidence/launch.txt"
adb_limit 15s -s emulator-5554 shell pidof "$ap"
python3 "$scripts/ui-smoke.py" "$qa/evidence"
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
route_receipt "$qa/evidence/emulator-routes.txt"
