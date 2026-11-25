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
startup="$qa/evidence/app-startup.txt"
record_startup() { printf '%s\n' "$1" >> "$startup"; }
if [[ $(adb_limit 6s -s emulator-5554 emu avd name | head -n1 | tr -d '\r') != jupiter-qa ]]; then
  record_startup 'display=wrong-avd'; exit 1
fi
adb_limit 6s -s emulator-5554 shell input keyevent KEYCODE_WAKEUP
adb_limit 6s -s emulator-5554 shell wm dismiss-keyguard
awake_unlocked() {
  local deadline=$((SECONDS+20)) power= policy=
  while ((SECONDS<deadline)); do
    if power=$(adb_limit 3s -s emulator-5554 shell dumpsys power 2>/dev/null) &&
       policy=$(adb_limit 3s -s emulator-5554 shell dumpsys window policy 2>/dev/null) &&
       grep -Eq '^[[:blank:]]*mWakefulness=Awake([[:space:]]|$)' <<<"$power" &&
       awk '/KeyguardServiceDelegate/{k=1;next} k&&/^[[:blank:]]*showing=false[[:space:]]*$/{ok=1;exit} k&&/^[[:blank:]]*showing=/{exit} END{exit !ok}' <<<"$policy"; then
      return 0
    fi
    sleep 1
  done
  return 1
}
if ! awake_unlocked; then record_startup 'display=awake-unlocked-not-proven'; exit 1; fi
record_startup 'display=awake-unlocked'
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
qa_await_offline_radios emulator-5554 "$qa/evidence/prelaunch-guest-routes.txt"
phase 'Guest radio and route checks passed immediately before synthetic launch'
startup_diagnostics() {
  local frames= exits= reasons=
  if frames=$(adb_limit 5s -s emulator-5554 shell dumpsys gfxinfo "$ap" 2>/dev/null); then
    if grep -Eq 'Total frames rendered: [1-9][0-9]*([[:space:]]|$)' <<<"$frames"; then
      record_startup 'qa_frames=observed'
    else record_startup 'qa_frames=none-reported'; fi
  else record_startup 'qa_frames=query-unavailable'; fi
  if exits=$(adb_limit 5s -s emulator-5554 shell dumpsys activity exit-info "$ap" 2>/dev/null); then
    reasons=$(grep -Eo 'reason=(4|5|6|7) \(' <<<"$exits" |
      awk -F '[= ]' '{ if($2==4) print "java-crash"; if($2==5) print "native-crash"; if($2==6) print "anr"; if($2==7) print "init-failure" }' |
      sort -u | paste -sd, - || true)
    record_startup "qa_exit=${reasons:-none-reported}"
  else record_startup 'qa_exit=query-unavailable'; fi
}
if ! response=$(adb_limit 12s -s emulator-5554 shell am start -n "$ap/.MainActivity" 2>&1) ||
   ! grep -Fq "cmp=$ap/.MainActivity" <<<"$response" ||
   grep -Eiq '(^Error|^Exception|unable to resolve|Permission Denial)' <<<"$response"; then
  record_startup 'start=not-accepted'; startup_diagnostics; exit 1
fi
record_startup 'start=accepted'
await_resumed() {
  local deadline=$((SECONDS+50)) pid= state=
  while ((SECONDS<deadline)); do
    if pid=$(adb_limit 4s -s emulator-5554 shell pidof "$ap" 2>/dev/null) &&
       [[ ${pid//$'\r'/} =~ ^[0-9]+([[:space:]][0-9]+)*$ ]]; then
      if [[ ${seen_pid:-no} == no ]]; then seen_pid=yes; record_startup 'qa_process=seen'; fi
      if state=$(adb_limit 4s -s emulator-5554 shell dumpsys activity activities 2>/dev/null) &&
         grep -Eq '(topResumedActivity|mResumedActivity)[^[:cntrl:]]*bd[.]jupiter[.]erp[.]qaoffline/([.]MainActivity|bd[.]jupiter[.]erp[.]qaoffline[.]MainActivity)([[:space:]}]|$)' <<<"$state"; then
        return 0
      fi
    fi
    sleep 1
  done
  return 1
}
if ! await_resumed; then record_startup 'qa_resumed=no'; startup_diagnostics; exit 1; fi
record_startup 'qa_resumed=yes'
# Only allowlisted constant markers are retained; raw logcat is never archived.
capture_auth_stages() {
  adb_limit 8s -s emulator-5554 logcat -d -s ReactNativeJS:V 2>/dev/null |
    grep -oE 'JUPITER_QA_AUTH (login-start|permission-start|gps-start|gps-returned|gps-settings-unsatisfied|gps-location-unavailable|gps-timeout|gps-request-denied|gps-services-disabled|gps-rejected-other|gps-native-request-rejected|gps-native-request-cancelled|gps-native-unauthorized|gps-native-unknown|location-services-on|location-services-off|gps-provider-on|gps-provider-off|gps-provider-unknown|network-provider-on|network-provider-off|network-provider-unknown|provider-status-failed|storage-clear-start|request-start|request-returned|storage-save-start|identity-start|identity-returned|login-failed)' > "$qa/evidence/auth-stages.txt" || true
  if [[ ! -s "$qa/evidence/auth-stages.txt" ]]; then
    printf '%s\n' 'No allowlisted auth stages observed' > "$qa/evidence/auth-stages.txt"
  fi
}
if ! python3 "$scripts/ui-smoke.py" "$qa/evidence"; then
  capture_auth_stages
  record_startup 'ui_smoke=failed'; startup_diagnostics; exit 1
fi
capture_auth_stages
record_startup 'ui_smoke=passed'
startup_diagnostics
host_namespace_is_loopback_only || { echo 'Host namespace missing loopback-only or route proof' >&2; exit 1; }
qa_await_offline_radios emulator-5554 "$qa/evidence/emulator-routes.txt"
phase 'Synthetic UI and final independent guest isolation checks passed'
