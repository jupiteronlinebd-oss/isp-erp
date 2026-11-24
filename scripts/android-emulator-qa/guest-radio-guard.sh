#!/usr/bin/env bash
# Requires a bounded data command and independent route/status checks by the caller.
qa_disable_guest_radios() {
  local serial=$1 output code
  timeout --kill-after=2s 8s adb -s "$serial" shell cmd connectivity airplane-mode enable || return 3
  timeout --kill-after=2s 8s adb -s "$serial" shell svc wifi disable || return 3
  if output=$(timeout --kill-after=2s 8s adb -s "$serial" shell svc data disable 2>&1); then
    return 0
  else
    code=$?
  fi
  # The exact stock guest may not have registered a phone service. This is not
  # evidence of isolation: both callers always require stable airplane/Wi-Fi/route probes.
  if [[ $code == 20 && ${output%$'\r'} == "cmd: Can't find service: phone" ]]; then
    echo 'Guest phone service unavailable; requiring independent radio and route proof'
    return 0
  fi
  printf 'Refusing QA: cellular disable command failed (%s)\n' "$code" >&2
  return 3
}
qa_radio_probe() {
  local deadline=$1 serial=$2 remaining
  shift 2
  remaining=$((deadline-SECONDS))
  (( remaining > 0 )) || return 1
  (( remaining < 8 )) || remaining=8
  timeout --kill-after=2s "${remaining}s" adb -s "$serial" "$@"
}
qa_await_offline_radios() {
  local serial=$1 routing=$2 deadline=$((SECONDS+45)) passes=0 airplane wifi last_airplane=unknown last_wifi=unknown
  while (( SECONDS < deadline )); do
    if ! airplane=$(qa_radio_probe "$deadline" "$serial" shell settings get global airplane_mode_on) ||
       ! wifi=$(qa_radio_probe "$deadline" "$serial" shell settings get global wifi_on) ||
       ! qa_radio_probe "$deadline" "$serial" shell 'ip -4 route show table all && ip -6 route show table all' > "$routing"; then
      echo 'Refusing QA: ADB isolation query failed' >&2
      return 3
    fi
    airplane="${airplane%$'\r'}"
    wifi="${wifi%$'\r'}"
    case "$airplane" in 0|1) last_airplane=$airplane ;; *) last_airplane=unknown ;; esac
    case "$wifi" in 0|1|2|3) last_wifi=$wifi ;; *) last_wifi=unknown ;; esac
    # Android 15 WifiSettingsStore: 0 is disabled; 3 is disabled by airplane
    # mode. 1 is enabled and 2 is the enabled-in-airplane override.
    if (( SECONDS < deadline )) && [[ $airplane == 1 && ( $wifi == 0 || $wifi == 3 ) ]] &&
       guest_default_routes_are_offline "$routing"; then
      ((passes+=1))
      (( passes < 2 )) || return 0
    else
      passes=0
    fi
    sleep 1
  done
  printf 'Refusing QA: guest radios/routes did not converge offline (airplane=%s wifi=%s)\n' "$last_airplane" "$last_wifi" >&2
  return 3
}
