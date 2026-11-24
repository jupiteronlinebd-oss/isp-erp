#!/usr/bin/env bash
# Read-only Oracle Ubuntu host preflight. Does not install, connect to devices,
# print secrets, change firewall rules, or start a service.
set -euo pipefail

failed=0
ok() { printf 'PASS: %s\n' "$1"; }
warn() { printf 'PENDING: %s\n' "$1"; failed=1; }

if [[ "$(uname -s)" == Linux ]]; then ok "Linux host"; else warn "Linux host required"; fi
if command -v node >/dev/null 2>&1; then
  version="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [[ "$version" =~ ^[0-9]+$ ]] && (( version >= 20 )); then ok "Node.js 20+"; else warn "Node.js 20+ required"; fi
else
  warn "Node.js not installed"
fi

if [[ -f /opt/jupiterbd-olt/olt-snmp-readonly-collector.mjs ]]; then
  ok "OLT collector script installed"
else
  warn "OLT collector script not installed"
fi
if [[ -f /opt/jupiterbd-olt/snmp-collector-delivery.mjs ]]; then
  ok "Shared collector delivery helper installed"
else
  warn "Shared collector delivery helper not installed"
fi
if [[ -f /opt/jupiterbd-olt/node_modules/net-snmp/package.json ]]; then
  ok "net-snmp dependency installed"
else
  warn "net-snmp dependency not installed"
fi
if [[ -f /etc/jupiterbd/olt-collector.json ]]; then
  if command -v python3 >/dev/null 2>&1 && python3 "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/validate-oracle-olt-config.py" /etc/jupiterbd/olt-collector.json >/dev/null 2>&1; then
    ok "private OLT configuration passes offline structure validation"
  else
    warn "OLT configuration is placeholder, invalid, or not readable (run validator separately)"
  fi
else
  warn "private OLT configuration not present"
fi
if [[ -f /etc/jupiterbd/olt-collector.env ]]; then
  ok "private collector environment file exists (content not displayed)"
else
  warn "private collector environment file not present"
fi
if command -v systemctl >/dev/null 2>&1 && systemctl cat jupiterbd-olt-collector.service >/dev/null 2>&1; then
  ok "systemd service installed"
else
  warn "systemd service not installed"
fi
printf '\nNo network connections, credentials, or service changes were made.\n'
if (( failed )); then exit 2; fi
