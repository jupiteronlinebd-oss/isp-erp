#!/usr/bin/env bash
# Oracle Ubuntu OLT collector installation (files only; NO service activation).
# Run from a checked-out JupiterBD ERP repository on the authorized Ubuntu host.
set -euo pipefail
if [[ "${EUID}" -ne 0 ]]; then echo "Run with sudo/root on Oracle Ubuntu" >&2; exit 1; fi
if [[ "$(uname -s)" != "Linux" ]]; then echo "Linux required" >&2; exit 1; fi
command -v node >/dev/null || { echo "Install Node.js 20+ first" >&2; exit 1; }
node -e 'if(Number(process.versions.node.split(".")[0])<20)process.exit(1)' || { echo "Node.js 20+ required" >&2; exit 1; }
command -v npm >/dev/null || { echo "npm required" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd required" >&2; exit 1; }
src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$src/scripts/olt-snmp-readonly-collector.mjs" && -f "$src/scripts/snmp-collector-delivery.mjs" && -f "$src/scripts/systemd/jupiterbd-olt-collector.service" ]] || { echo "Run from a complete repository checkout" >&2; exit 1; }
# Fail before changing accounts or installing files when the lockfile is absent.
# Require an operator-reviewed lockfile for reproducible production installs.
if [[ ! -f /opt/jupiterbd-olt/package-lock.json ]]; then
  echo "Missing reviewed /opt/jupiterbd-olt/package-lock.json; generate and review it before installation." >&2
  echo "Example (review before use): cd /opt/jupiterbd-olt && npm install --package-lock-only --ignore-scripts" >&2
  exit 2
fi
if ! id jupiter-olt >/dev/null 2>&1; then
  useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin jupiter-olt
fi
install -d -m 0755 -o root -g root /opt/jupiterbd-olt
install -d -m 0750 -o root -g jupiter-olt /etc/jupiterbd
install -m 0644 -o root -g root "$src/scripts/olt-snmp-readonly-collector.mjs" /opt/jupiterbd-olt/olt-snmp-readonly-collector.mjs
install -m 0644 -o root -g root "$src/scripts/snmp-collector-delivery.mjs" /opt/jupiterbd-olt/snmp-collector-delivery.mjs
# Pin to a local package manifest; avoid npm install in the ERP root.
if [[ ! -f /opt/jupiterbd-olt/package.json ]]; then
  printf '%s\n' '{"private":true,"type":"module","dependencies":{"net-snmp":"^3.0.0"}}' >/opt/jupiterbd-olt/package.json
fi
(cd /opt/jupiterbd-olt && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
# Never overwrite operator-managed credentials, OIDs or configuration.
if [[ ! -e /etc/jupiterbd/olt-collector.json ]]; then
  install -m 0640 -o root -g jupiter-olt "$src/scripts/olt-snmp-readonly.example.json" /etc/jupiterbd/olt-collector.json
  echo "Created placeholder OLT config; verify actual IDs, MIB OIDs and SNMP settings before starting."
fi
if [[ ! -e /etc/jupiterbd/olt-collector.env ]]; then
  (umask 0077; printf '%s\n' '# Set OLT_COLLECTOR_TOKEN and SNMP credential environment variables before activation' > /etc/jupiterbd/olt-collector.env)
  chown root:jupiter-olt /etc/jupiterbd/olt-collector.env
  chmod 0640 /etc/jupiterbd/olt-collector.env
fi
unit=/etc/systemd/system/jupiterbd-olt-collector.service
if [[ -e "$unit" ]] && ! cmp -s "$src/scripts/systemd/jupiterbd-olt-collector.service" "$unit"; then
  echo "Existing systemd unit differs; refusing overwrite. Review manually: $unit" >&2
  exit 2
fi
install -m 0644 -o root -g root "$src/scripts/systemd/jupiterbd-olt-collector.service" "$unit"
systemctl daemon-reload
echo "Collector files installed; service NOT enabled or started."
echo "Complete private configuration, Cloudflare secret, D1 schema, OID and connectivity checks first."
echo "Then explicitly run: sudo systemctl enable --now jupiterbd-olt-collector"
