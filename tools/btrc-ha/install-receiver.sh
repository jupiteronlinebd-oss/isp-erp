#!/usr/bin/env bash
# JupiterBD BTRC receiver. Installs ONLY on a new, independent Ubuntu log host.
# Does not modify MikroTik, ERP, Cloudflare, Proxmox, or existing receiver configs.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEST="/etc/rsyslog.d/55-jupiterbd-btrc-ha.conf"
LOG_ROOT="/var/log/jupiterbd-btrc"

usage() {
  echo "Dry-run: sudo BTRC_WG_BIND_IP=10.99.99.1 BTRC_PORT=6514 bash tools/btrc-ha/install-receiver.sh --apply"
  echo "BTRC_WG_BIND_IP must be the already configured local WireGuard IP (primary or secondary)."
  echo "Install independently on a local Bangladesh host and an authorized Oracle VM; this script does not configure a VPN."
}
if [[ "${1:-}" != "--apply" ]]; then
  usage
  exit 0
fi
if [[ "$EUID" -ne 0 ]]; then echo "Run with sudo/root on a dedicated Ubuntu log receiver." >&2; exit 1; fi
: "${BTRC_WG_BIND_IP:?Specify the existing receiver-side WireGuard IPv4 address}"
PORT="${BTRC_PORT:-6514}"
if ! [[ "$BTRC_WG_BIND_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] ||
   ! [[ "$PORT" =~ ^[0-9]+$ ]] || ((PORT < 1025 || PORT > 65535)); then
  echo "Invalid WireGuard IPv4 address or TCP port (must be >1024)." >&2
  exit 1
fi
if ! ip -o -4 addr show | grep -Fq "inet $BTRC_WG_BIND_IP/"; then
  echo "WireGuard IP $BTRC_WG_BIND_IP is not configured on this server. Nothing changed." >&2
  exit 1
fi
if [[ ! -f /etc/os-release ]] || ! grep -q '^ID=ubuntu' /etc/os-release; then
  echo "Only Ubuntu was validated for this receiver; refusing to modify host." >&2
  exit 1
fi
if [[ "$(timedatectl show -p Timezone --value 2>/dev/null)" != "Asia/Dhaka" ]]; then
  echo "Receiver host must use Asia/Dhaka timezone for daily archive boundaries. Set timezone on THIS dedicated host, then retry." >&2
  exit 1
fi

# Preserve any pre-existing rsyslog config. apt is run only on this new host.
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y rsyslog python3
install -d -o syslog -g adm -m 0750 "$LOG_ROOT"
TEMP="$(mktemp)"
BACKUP=""
trap 'rm -f "$TEMP"' EXIT
sed -e "s/__BTRC_WG_BIND_IP__/$BTRC_WG_BIND_IP/g" \
    -e "s/__BTRC_PORT__/$PORT/g" \
    "$SCRIPT_DIR/rsyslog-receiver.conf.tpl" > "$TEMP"

if [[ -e "$DEST" ]]; then
  if cmp -s "$TEMP" "$DEST"; then
    echo "Existing receiver config already matches; no rewrite."
    exit 0
  fi
  BACKUP="$DEST.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp -p "$DEST" "$BACKUP"
fi
install -m 0644 "$TEMP" "$DEST"
if ! rsyslogd -N1; then
  if [[ -n "$BACKUP" ]]; then
    cp -p "$BACKUP" "$DEST"
  else
    rm -f "$DEST"
  fi
  echo "rsyslog validation failed. Previous config restored; receiver not enabled." >&2
  exit 1
fi
systemctl reload-or-restart rsyslog
systemctl is-active --quiet rsyslog
echo "Receiver running on $BTRC_WG_BIND_IP:$PORT (TCP/CEF over existing WireGuard only)."
echo "Require host firewall allowing TCP/$PORT exclusively from the JOS-R5 WireGuard source."
echo "DO NOT enable router forwarding until both independent receivers pass synthetic test."
