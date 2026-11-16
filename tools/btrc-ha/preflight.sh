#!/usr/bin/env bash
# Read-only local/oracle receiver prerequisites. Safe to run on a new host.
# This does not start services, open a firewall or expose credentials.
set -euo pipefail
bad=0
log() { printf '%s\n' "$1"; }
check() { if command -v "$1" >/dev/null 2>&1; then log "PASS command: $1"; else log "MISSING command: $1"; bad=$((bad+1)); fi; }
for cmd in bash python3 ip timedatectl rsyslogd zstd age aws sha256sum flock; do check "$cmd"; done
if [[ -r /etc/os-release ]] && grep -q '^ID=ubuntu' /etc/os-release; then
  log "PASS: Ubuntu receiver host"
else
  log "WARN: Receiver installer is validated on Ubuntu 24.04 only"
  bad=$((bad+1))
fi
if command -v timedatectl >/dev/null 2>&1; then
  actual_tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  if [[ "$actual_tz" == "Asia/Dhaka" ]]; then log "PASS: Asia/Dhaka receiver timezone"; else
    log "MISSING: Asia/Dhaka timezone (currently: $actual_tz)"; bad=$((bad+1))
  fi
fi
if [[ -n "${BTRC_WG_BIND_IP:-}" ]]; then
  if command -v ip >/dev/null 2>&1 && ip -o -4 addr show | grep -Fq "inet $BTRC_WG_BIND_IP/"; then
    log "PASS: supplied WireGuard receiver IP exists on this host"
  else
    log "MISSING: supplied WireGuard receiver IP is not assigned locally"
    bad=$((bad+1))
  fi
else
  log "MISSING: set BTRC_WG_BIND_IP for independent receiver verification"
  bad=$((bad+1))
fi
if [[ -d /var/log/jupiterbd-btrc ]]; then
  log "PASS: local log destination exists"
else
  log "INFO: no log files yet; fresh receiver installation is required"
fi
log "Preflight missing checks: $bad (zero configuration changes)"
if ((bad>0));then exit 2;fi
