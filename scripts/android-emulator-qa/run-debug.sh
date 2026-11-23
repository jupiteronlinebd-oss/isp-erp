#!/usr/bin/env bash
# Requires a new network namespace with loopback as the only interface.
set -euo pipefail
qa=$1
scripts=$2
mkdir -p "$qa/evidence"
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test -z "$(ip -4 route show)"
test -z "$(ip -6 route show)"
ip -o link show > "$qa/evidence/network-namespace.txt"
adb start-server
emulator -avd jupiter-qa -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect   -no-snapshot -wipe-data -netdelay none -netspeed full > "$qa/evidence/emulator.log" 2>&1 &
emulator_pid=$!
fixture_pid=
cleanup() {
  if test -n "$fixture_pid"; then kill "$fixture_pid" 2>/dev/null || true; fi
  adb -s emulator-5554 reverse --remove-all 2>/dev/null || true
  kill "$emulator_pid" 2>/dev/null || true
  adb kill-server || true
}
trap cleanup EXIT
timeout 300 adb -s emulator-5554 wait-for-device
for n in $(seq 1 150); do
  [[ "$(adb -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] && break
  sleep 2
done
bash "$scripts/prepare-emulator.sh" emulator-5554 "$qa/qa.apk"
python3 "$scripts/fixture.py" --cert "$qa/cert.pem" --key "$qa/key.pem" &
fixture_pid=$!
for n in $(seq 1 15); do
  curl -fsS --cacert "$qa/cert.pem" https://localhost:8443/api/mobile/display-copy >/dev/null && break
  sleep 1
done
curl -fsS --cacert "$qa/cert.pem" https://localhost:8443/api/mobile/display-copy >/dev/null
adb -s emulator-5554 reverse tcp:8443 tcp:8443
adb -s emulator-5554 reverse --list | tee "$qa/evidence/adb-reverse.txt"
test "$(adb -s emulator-5554 reverse --list | grep -c tcp:8443)" = 1
ap=bd.jupiter.erp.qaoffline
adb -s emulator-5554 shell pm path "$ap"
test -z "$(adb -s emulator-5554 shell pm path bd.jupiter.erp.mobile 2>/dev/null || true)"
adb -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_COARSE_LOCATION
adb -s emulator-5554 shell pm grant "$ap" android.permission.ACCESS_FINE_LOCATION
adb -s emulator-5554 shell cmd location set-location-enabled true
adb -s emulator-5554 emu geo fix 90.1 23.5
adb -s emulator-5554 shell am start -W "$ap/.MainActivity" | tee "$qa/evidence/launch.txt"
adb -s emulator-5554 shell pidof "$ap"
python3 "$scripts/ui-smoke.py" "$qa/evidence"
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test -z "$(ip -4 route show)"
test -z "$(ip -6 route show)"
adb -s emulator-5554 shell 'ip -4 route show table all && ip -6 route show table all' > "$qa/evidence/emulator-routes.txt"
! grep -Eq '^default([[:space:]]|$)' "$qa/evidence/emulator-routes.txt"
